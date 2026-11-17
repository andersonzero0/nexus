import type { ExecutionEvent } from "@nexus/contracts";

export type AccessEntryKind = "denied" | "revoked";

export interface AccessEntry {
  readonly kind: AccessEntryKind;
  readonly title: string;
  readonly detail: string;
  readonly tone: "danger" | "warning";
}

/** Short, plain-language headline per denial code (the server's reason stays as the detail line). */
const DENIED_TITLE: Readonly<Record<string, string>> = {
  NOT_AUTHORIZED: "Denied: no permission for this",
  GRANT_REVOKED: "Denied: access was revoked",
  RESOURCE_NOT_IN_SCOPE: "Denied: that resource is not part of this task",
  RESTRICTION_VIOLATION: "Denied: blocked by a limit on the grant",
  CAPABILITY_UNKNOWN: "Denied: unknown capability",
  TOOL_UNKNOWN: "Denied: no such tool",
  TOOL_NOT_ASSIGNED: "Denied: tool is not assigned to this agent",
  TOOL_DISABLED: "Denied: tool is disabled",
  TOOL_UNAVAILABLE: "Denied: tool is unavailable",
  APPROVAL_UNAVAILABLE: "Denied: needs approval, which is not available yet",
  APPROVAL_REJECTED: "Denied: you rejected this action",
  APPROVAL_EXPIRED: "Denied: the approval request expired",
  INPUT_UNAVAILABLE: "Denied: the approved parameters are unavailable",
  INPUT_CHANGED: "Denied: the repeated call differs from the original",
};

/** `tool.denied`: what was refused and why. Distinct from a tool failure — nothing was attempted. */
export function describeToolDenied(e: Extract<ExecutionEvent, { type: "tool.denied" }>): AccessEntry {
  return { kind: "denied", title: DENIED_TITLE[e.payload.code] ?? "Denied", detail: e.payload.reason, tone: "danger" };
}

/** `grant.revoked`: the user took access away while this task was running; the next action on it is refused. */
export function describeGrantRevoked(e: Extract<ExecutionEvent, { type: "grant.revoked" }>): AccessEntry {
  const what = e.payload.toolKey ? `the tool ${e.payload.toolKey}` : e.payload.resourceId ? "a resource" : "a permission";
  return { kind: "revoked", title: "Access revoked", detail: `You revoked this agent's access to ${what}. Its next action that needs it is refused.`, tone: "warning" };
}
