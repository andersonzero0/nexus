import type { CapabilityKey, ResourceType, ToolResultContent } from "@nexus/contracts";
import type { UrlRestrictions } from "@nexus/domain";
import type { HostBridgePort } from "../host/host-bridge.port.js";
import type { McpPort } from "../integrations/mcp.port.js";

export type { HostBridgePort, HostBridgeRequest } from "../host/host-bridge.port.js";

/** The resource an operation targets, as the adapter needs it. Never carries secrets. */
export interface ResourceRecord {
  readonly id: string;
  readonly type: ResourceType;
  readonly name: string;
  readonly ownerId: string;
  /** Environment that hosts the resource (origin_kind = environment), else null. */
  readonly environmentId: string | null;
  readonly config: Readonly<Record<string, unknown>>;
}

export interface GrantRestrictions extends UrlRestrictions {
  readonly paths?: readonly string[] | undefined;
  readonly commands?: ReadonlyArray<{ path: string; argsPattern?: string }> | undefined;
}

export type InputActivityKind = "click" | "move" | "drag" | "scroll" | "key" | "type";

/** What the user's live view overlays for an input action (never contains typed text, only a masked marker). */
export interface InputActivity {
  readonly kind: InputActivityKind;
  readonly x?: number;
  readonly y?: number;
  readonly keys?: readonly string[];
  readonly textMasked?: string;
}

/** An operation the gateway has ALREADY authorized (the adapter never re-reads grants). */
export interface AuthorizedOperation {
  readonly invocationId: string;
  readonly executionId: string;
  readonly agentId: string;
  readonly resource: ResourceRecord;
  readonly toolKey: string;
  readonly capabilityKey: CapabilityKey;
  /** Schema-validated by the gateway. */
  readonly input: Readonly<Record<string, unknown>>;
  readonly restrictions: GrantRestrictions;
  /**
   * Whether the agent may SEE this resource's screen: it holds `desktop.view` on it and has `desktop.screenshot`. Computed by the gateway; an adapter that
   * would show the screen as a side effect of another tool (a picture after a click) does so only when this is true. Absent means no.
   */
  readonly mayShowScreen?: boolean;
  readonly deadline: Date;
  /** Aborted when the execution is cancelled. */
  readonly signal: AbortSignal;
}

export type OperationResult =
  | { readonly ok: true; readonly content: ToolResultContent; readonly display: unknown; readonly truncated: boolean; readonly inputActivity?: readonly InputActivity[] }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string; readonly retryable: boolean } };

export type ResourceHealth = { readonly status: "available" } | { readonly status: "unavailable" | "disconnected" | "unauthorized"; readonly reason: string };

export interface CapturedImage {
  readonly data: Buffer;
  readonly contentType: "image/webp" | "image/png";
  readonly width: number;
  readonly height: number;
}

export interface AdapterContext {
  /** Resolves a running environment's env-agent URL and token (never exposed beyond the adapter). */
  environments: {
    endpointsFor(environmentId: string): Promise<{ envAgentUrl: string }>;
    agentToken(environmentId: string): Promise<string>;
  };
  /** The host bridge (M3); absent in contexts that cannot reach it. */
  hostBridge?: HostBridgePort;
  /** The MCP client (M3); absent in contexts that cannot reach it. */
  mcp?: McpPort;
}

export interface ResourceAdapter {
  readonly type: ResourceType;
  /** Tool keys this adapter executes. */
  readonly toolKeys: readonly string[];
  execute(ctx: AdapterContext, op: AuthorizedOperation): Promise<OperationResult>;
  health(ctx: AdapterContext, resource: ResourceRecord): Promise<ResourceHealth>;
  /** After-action visual capture for visual resources. */
  capture?(ctx: AdapterContext, resource: ResourceRecord): Promise<CapturedImage>;
}

/** Text returned to the model is capped at 32 KB; the full text (up to 10 MB) is stored separately by the gateway. */
export const MODEL_TEXT_LIMIT = 32 * 1024;
export const FULL_TEXT_LIMIT = 10 * 1024 * 1024;

export const fail = (code: string, message: string, retryable = false): OperationResult => ({ ok: false, error: { code, message, retryable } });

export const textResult = (text: string, display?: unknown, inputActivity?: readonly InputActivity[], truncated = false): OperationResult => ({
  ok: true,
  content: [{ type: "text", text }],
  display: display ?? { text: text.slice(0, 2000) },
  truncated,
  ...(inputActivity ? { inputActivity } : {}),
});

export class AdapterRegistry {
  private readonly byTool = new Map<string, ResourceAdapter>();
  private readonly byType = new Map<ResourceType, ResourceAdapter>();
  constructor(adapters: readonly ResourceAdapter[]) {
    for (const a of adapters) {
      this.byType.set(a.type, a);
      for (const k of a.toolKeys) this.byTool.set(k, a);
    }
  }
  forTool(toolKey: string): ResourceAdapter | undefined {
    // MCP tools are discovered at run time (`mcp.<integrationId>.<name>`), so they belong to the adapter of their type
    return this.byTool.get(toolKey) ?? (toolKey.startsWith("mcp.") ? this.byType.get("mcp_server") : undefined);
  }
  forType(type: ResourceType): ResourceAdapter | undefined {
    return this.byType.get(type);
  }
}
