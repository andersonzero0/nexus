import { parseMcpToolKey, type ToolResultContent } from "@nexus/contracts";
import { fail, MODEL_TEXT_LIMIT, type AdapterContext, type AuthorizedOperation, type OperationResult, type ResourceAdapter, type ResourceHealth, type ResourceRecord } from "../adapter.js";
import { McpCallError, McpInvalidOutputError, McpUnreachableError, type McpBlock } from "../../integrations/mcp.port.js";

const CALL_TIMEOUT_MS = 60_000;
const MAX_IMAGE_BASE64 = 1024 * 1024;
const MODEL_IMAGE_TYPES = new Set(["image/png", "image/webp"]);
const MAX_ERROR_TEXT = 2000;

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * An MCP server (T252, research R17): `tools/call` through the control plane's own client, only after the gateway authorized
 * the call with an active tool grant. EVERYTHING that comes back is untrusted data: text and PNG/WebP images are passed on
 * (bounded; the gateway redacts and truncates), anything else is only summarized, and a result that breaks the tool's own
 * `outputSchema` is `MCP_INVALID_OUTPUT` — the step fails, the execution carries on.
 */
export class McpAdapter implements ResourceAdapter {
  readonly type = "mcp_server" as const;
  /** Dynamic: `mcp.<integrationId>.<name>` keys are routed here by type. */
  readonly toolKeys: readonly string[] = [];

  async execute(ctx: AdapterContext, op: AuthorizedOperation): Promise<OperationResult> {
    const parsed = parseMcpToolKey(op.toolKey);
    if (!parsed) return fail("TOOL_UNAVAILABLE", `${op.toolKey} is not an integration tool`);
    // the tool must belong to the integration whose resource the gateway resolved: never trust the key alone
    if (parsed.integrationId !== op.resource.config["integrationId"]) return fail("TOOL_UNAVAILABLE", "the tool does not belong to this integration");
    if (!ctx.mcp) return fail("INTEGRATION_UNREACHABLE", "The integration client is not available", true);
    const timeoutMs = Math.max(1000, Math.min(CALL_TIMEOUT_MS, op.deadline.getTime() - Date.now()));
    try {
      const r = await ctx.mcp.call({ integrationId: parsed.integrationId, name: parsed.name, args: { ...op.input }, timeoutMs, signal: op.signal });
      const content: ToolResultContent = [];
      let text = "";
      const notes: string[] = [];
      for (const b of r.content) {
        const mapped = mapBlock(b);
        if (mapped.text !== undefined) text += `${text ? "\n" : ""}${mapped.text}`;
        if (mapped.image) content.push(mapped.image);
        if (mapped.note) notes.push(mapped.note);
      }
      if (text === "" && r.structuredContent !== undefined) text = JSON.stringify(r.structuredContent);
      const summary = notes.length > 0 ? `${text}${text ? "\n" : ""}${notes.join("\n")}` : text;
      if (r.isError) return fail("MCP_TOOL_ERROR", (summary || "the tool reported an error").slice(0, MAX_ERROR_TEXT));
      return {
        ok: true,
        content: [...(summary !== "" ? [{ type: "text" as const, text: summary }] : []), ...content],
        display: { text: summary.slice(0, 2000), ...(r.structuredContent !== undefined ? { structured: true } : {}) },
        truncated: summary.length > MODEL_TEXT_LIMIT,
      };
    } catch (e) {
      if (e instanceof McpInvalidOutputError) return fail("MCP_INVALID_OUTPUT", e.message.slice(0, 500));
      if (e instanceof McpCallError) return fail(e.code === "TOOL_TIMEOUT" ? "TOOL_TIMEOUT" : "MCP_ERROR", e.message.slice(0, 500), e.code === "TOOL_TIMEOUT");
      if (e instanceof McpUnreachableError) return fail(e.reason === "unauthorized" ? "INTEGRATION_UNAUTHORIZED" : "INTEGRATION_UNREACHABLE", e.message, e.reason !== "unauthorized");
      if (op.signal.aborted) return fail("RESOURCE_UNAVAILABLE", "The integration call was cancelled", true);
      return fail("TOOL_ERROR", e instanceof Error ? e.message.slice(0, 300) : "The integration call failed");
    }
  }

  health(_ctx: AdapterContext, resource: ResourceRecord): Promise<ResourceHealth> {
    // the integration's status is mirrored onto its resource by the integrations module
    return Promise.resolve({ status: "available" as const, ...(resource.id ? {} : {}) });
  }
}

function mapBlock(b: McpBlock): { text?: string; image?: ToolResultContent[number]; note?: string } {
  switch (b.type) {
    case "text":
      return { text: str(b["text"]) ?? "" };
    case "image": {
      const mime = str(b["mimeType"]);
      const data = str(b["data"]);
      if (mime && data && MODEL_IMAGE_TYPES.has(mime) && data.length <= MAX_IMAGE_BASE64) return { image: { type: "image", mediaType: mime === "image/png" ? "image/png" : "image/webp", dataBase64: data } };
      return { note: `[image omitted: ${mime ?? "unknown type"}, ${String(data?.length ?? 0)} base64 characters]` };
    }
    case "resource_link":
      return { note: `[link to a resource: ${(str(b["uri"]) ?? "").slice(0, 200)}]` };
    case "resource": {
      const inner = b["resource"] as { uri?: unknown; text?: unknown } | undefined;
      return typeof inner?.text === "string" ? { text: inner.text } : { note: `[embedded resource: ${(str(inner?.uri) ?? "").slice(0, 200)}]` };
    }
    default:
      return { note: `[${b.type.slice(0, 40)} content omitted]` };
  }
}
