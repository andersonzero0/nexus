import { BridgeFsListResultSchema, BridgeFsReadResultSchema, BridgeFsWriteResultSchema } from "@nexus/contracts";
import { pathAllowed } from "@nexus/domain";
import { fail, textResult, type AdapterContext, type AuthorizedOperation, type OperationResult, type ResourceAdapter, type ResourceHealth, type ResourceRecord } from "../adapter.js";
import { callBridge, hostHealth } from "../host-support.js";

const CALL_TIMEOUT_MS = 30_000;

/**
 * An enabled host folder (T242): `host_fs.list|read|write|delete` through the host bridge. The gateway has already
 * authorized the call; this adapter re-checks the grant's `paths` restriction on the ACTUAL input, and the bridge
 * re-validates the folder scope again (root, mode, traversal, links) — three independent checks (defense in depth).
 * File content is untrusted data: it goes back to the model as text and is never interpreted by the platform.
 */
export class HostFsAdapter implements ResourceAdapter {
  readonly type = "host_filesystem" as const;
  readonly toolKeys = ["host_fs.list", "host_fs.read", "host_fs.write", "host_fs.delete"] as const;

  async execute(ctx: AdapterContext, op: AuthorizedOperation): Promise<OperationResult> {
    const path = typeof op.input["path"] === "string" ? op.input["path"] : "";
    if (op.restrictions.paths !== undefined && !pathAllowed(path, op.restrictions.paths)) {
      return fail("RESTRICTION_VIOLATION", "the path is outside the sub-paths this grant allows");
    }
    const timeoutMs = Math.max(1000, Math.min(CALL_TIMEOUT_MS, op.deadline.getTime() - Date.now()));
    const bridge = (action: "list" | "read" | "write" | "delete", body: unknown) => callBridge(ctx, { kind: "fs", resourceId: op.resource.id, action, body, timeoutMs, signal: op.signal });
    switch (op.toolKey) {
      case "host_fs.list": {
        const r = await bridge("list", { path: path === "" ? "." : path });
        if (!r.ok) return r.result;
        const out = BridgeFsListResultSchema.parse(r.body);
        const lines = out.entries.map((e) => `${e.kind}\t${String(e.size)}\t${e.name}`);
        return textResult(lines.length > 0 ? lines.join("\n") : "(empty directory)", { entries: out.entries.length }, undefined, out.truncated);
      }
      case "host_fs.read": {
        const r = await bridge("read", { path });
        if (!r.ok) return r.result;
        const out = BridgeFsReadResultSchema.parse(r.body);
        const text = out.encoding === "base64" ? `[binary file, ${String(out.size)} bytes, base64]\n${out.content}` : out.content;
        return textResult(text, { size: out.size, encoding: out.encoding }, undefined, out.truncated);
      }
      case "host_fs.write": {
        const content = typeof op.input["content"] === "string" ? op.input["content"] : "";
        const r = await bridge("write", { path, content, encoding: "utf8", mode: "overwrite" });
        if (!r.ok) return r.result;
        const out = BridgeFsWriteResultSchema.parse(r.body);
        return textResult(`wrote ${String(out.bytesWritten)} bytes to ${path}`, { bytesWritten: out.bytesWritten });
      }
      case "host_fs.delete": {
        const r = await bridge("delete", { path });
        if (!r.ok) return r.result;
        return textResult(`deleted ${path}`);
      }
      default:
        return fail("TOOL_UNAVAILABLE", `${op.toolKey} is not a host folder tool`);
    }
  }

  health(ctx: AdapterContext, resource: ResourceRecord): Promise<ResourceHealth> {
    return hostHealth(ctx, resource);
  }
}
