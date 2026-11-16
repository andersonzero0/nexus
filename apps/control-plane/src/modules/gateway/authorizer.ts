import type { ExecutionRow } from "../executions/execution-mapper.js";
import type { ToolRow } from "../agents/tool-resolution.service.js";

export const AUTHORIZER = Symbol("NEXUS_AUTHORIZER");

export interface AuthorizeInput {
  readonly execution: ExecutionRow;
  readonly tool: ToolRow;
  /** The tool is assigned to the agent. */
  readonly assigned: boolean;
  /** Resolved target resource (resource-bound tools only). */
  readonly resourceId: string | null;
  readonly input: unknown;
}

export type AuthDecision =
  | { readonly kind: "allow"; readonly grantId?: string }
  | { readonly kind: "deny"; readonly reason: string; readonly code: string }
  | { readonly kind: "hold"; readonly reason: "user_control" | "resource_unavailable" }
  | { readonly kind: "require_approval"; readonly policyId?: string };

/**
 * Port for gateway step 7. Re-evaluated on every call with current grants/policies (FR-035, FR-036). US1 binds
 * `GlobalToolsAuthorizer`; US3 replaces it with the grants-based authorizer without touching the gateway.
 */
export interface Authorizer {
  authorize(input: AuthorizeInput): Promise<AuthDecision>;
}

/** Default deny: only an enabled, assigned, global tool is allowed; everything else is denied. */
export class GlobalToolsAuthorizer implements Authorizer {
  authorize(i: AuthorizeInput): Promise<AuthDecision> {
    if (i.tool.kind === "global" && i.tool.enabled && i.assigned) return Promise.resolve({ kind: "allow" });
    return Promise.resolve({ kind: "deny", code: "NOT_AUTHORIZED", reason: `no authorization for ${i.tool.key}` });
  }
}
