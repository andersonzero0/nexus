/** Platform notes sent at most once per run when the model ends on a failed or denied action (contracts/prompt-layers.md §9, FR-048). */
export type ReminderKind = "failure" | "denial";

export const reminderText = (kind: ReminderKind, code: string): string =>
  kind === "failure"
    ? `Platform note: your last action failed (${code}). Try another way, or tell the owner that the work is not done.`
    : `Platform note: the owner denied that action (${code}). Do not try it again. Tell the owner what was not done.`;

/** Denials that are name slips of the model, not a decision about permission: they count as failures. */
export const NAME_SLIP_CODES: ReadonlySet<string> = new Set(["TOOL_UNKNOWN", "TOOL_NOT_OFFERED"]);

/** Denial codes that are about permission (quality signal "permission denial", R19). */
export const PERMISSION_DENIAL_CODES: ReadonlySet<string> = new Set([
  "NOT_AUTHORIZED", "GRANT_REVOKED", "CAPABILITY_UNKNOWN", "RESTRICTION_VIOLATION", "HOST_COMMAND_NOT_ALLOWED", "APPROVAL_REJECTED", "APPROVAL_EXPIRED",
]);

/** Every denial code a reminder of kind `denial` can carry. */
export const DENIAL_CODES: ReadonlySet<string> = new Set([
  ...PERMISSION_DENIAL_CODES, "RESOURCE_NOT_IN_SCOPE", "TOOL_NOT_ASSIGNED", "TOOL_DISABLED", "HANDOFF_NO_TOOLS",
]);

export type CallStatus = "succeeded" | "failed" | "denied";

/**
 * What the last tool outcome of a run means for a reminder: a `denied` call (except the two name slips) is a denial, a `failed` one is
 * a failure, a name slip counts as a failure, and a success needs none.
 */
export function classifyOutcome(status: CallStatus, code: string | null | undefined): ReminderKind | null {
  if (status === "succeeded") return null;
  if (status === "failed") return "failure";
  return code !== undefined && code !== null && NAME_SLIP_CODES.has(code) ? "failure" : "denial";
}

/** A name slip of the model (R19): the quality signal "name rejection". */
export const isNameRejection = (status: CallStatus, code: string | null | undefined): boolean =>
  (status === "denied" && code !== undefined && code !== null && NAME_SLIP_CODES.has(code)) ||
  (status === "failed" && (code === "RESOURCE_UNKNOWN" || code === "RESOURCE_AMBIGUOUS" || code === "MEMORY_ITEM_UNKNOWN" || code === "OUTPUT_REF_UNKNOWN"));
