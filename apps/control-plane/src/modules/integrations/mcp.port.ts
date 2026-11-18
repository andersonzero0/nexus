/** How a registered MCP server fails. Kept free of the SDK so adapters never import it (they only see this port). */
export class McpUnreachableError extends Error {
  constructor(
    message: string,
    readonly reason: "unreachable" | "unauthorized" | "error",
  ) {
    super(message);
    this.name = "McpUnreachableError";
  }
}

/** The server answered, but its output violates its own declared `outputSchema` (or is otherwise malformed): MCP_INVALID_OUTPUT. */
export class McpInvalidOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpInvalidOutputError";
  }
}

/** The server answered with a protocol-level error (bad arguments, unknown tool, timeout): the call failed, the server is fine. */
export class McpCallError extends Error {
  constructor(
    message: string,
    readonly code: "MCP_ERROR" | "TOOL_TIMEOUT",
  ) {
    super(message);
    this.name = "McpCallError";
  }
}

export interface McpCallRequest {
  readonly integrationId: string;
  /** The tool's own name on the server. */
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
}

/** One content block as the server sent it. UNTRUSTED. */
export type McpBlock = { readonly type: string; readonly [key: string]: unknown };

export interface McpCallResult {
  /** The server marked the result as a tool-level error. */
  readonly isError: boolean;
  readonly content: readonly McpBlock[];
  readonly structuredContent?: unknown;
}

/** The MCP client as the adapter sees it. */
export interface McpPort {
  call(req: McpCallRequest): Promise<McpCallResult>;
}
