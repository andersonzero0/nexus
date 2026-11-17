import type { DbOrTx } from "../../infra/db/client.js";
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
  /**
   * The gateway's open transaction. Reads MUST go through it: the gateway holds a pooled connection for the whole
   * `prepare`, so a second connection per call lets a burst of concurrent calls starve the pool and deadlock.
   */
  readonly db?: DbOrTx;
}

export type AuthDecision =
  | { readonly kind: "allow"; readonly grantId?: string }
  | { readonly kind: "deny"; readonly reason: string; readonly code: string }
  | { readonly kind: "hold"; readonly reason: "user_control" | "resource_unavailable" }
  | {
      readonly kind: "require_approval";
      readonly policyId?: string;
      readonly capabilityKey: string;
      /** Expiry of the winning policy (seconds); `null` = the policy sets none (the user-level default applies). */
      readonly expiryS: number | null;
      readonly grantId?: string;
    };

/**
 * Port for gateway step 7. Re-evaluated on every call with current grants/policies (FR-035, FR-036). Production binds
 * `DomainAuthorizer`; `GlobalToolsAuthorizer` stays as the minimal default-deny implementation for unit tests.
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
