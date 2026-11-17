import { DomainError } from "../errors.js";

export const APPROVAL_STATUSES = ["pending", "approved", "rejected", "expired", "cancelled"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** What happened to the operation after the decision (data-model `approval_requests.outcome`, FR-043). */
export const APPROVAL_OUTCOMES = ["executed_succeeded", "executed_failed", "not_executed"] as const;
export type ApprovalOutcome = (typeof APPROVAL_OUTCOMES)[number];

/**
 * data-model "approval_requests" state machine: `pending → approved | rejected | expired | cancelled`.
 * Terminal states are immutable, so a replayed or racing decision can never turn a rejection into an approval (SC-010).
 */
export const APPROVAL_TRANSITIONS: Readonly<Record<ApprovalStatus, readonly ApprovalStatus[]>> = {
  pending: ["approved", "rejected", "expired", "cancelled"],
  approved: [],
  rejected: [],
  expired: [],
  cancelled: [],
};

export const isDecidedApproval = (s: ApprovalStatus): boolean => s !== "pending";

export const canTransitionApproval = (from: ApprovalStatus, to: ApprovalStatus): boolean => APPROVAL_TRANSITIONS[from].includes(to);

/** Only `approved` lets the operation run; rejection, expiry and cancellation never do. */
export const permitsExecution = (s: ApprovalStatus): boolean => s === "approved";

/** Validates a move. Moving out of a decided state is `APPROVAL_ALREADY_DECIDED` (HTTP 409), anything else invalid is `INVALID_TRANSITION`. */
export function transitionApproval(from: ApprovalStatus, to: ApprovalStatus): ApprovalStatus {
  if (canTransitionApproval(from, to)) return to;
  if (isDecidedApproval(from)) throw new DomainError("APPROVAL_ALREADY_DECIDED", `The approval request was already ${from}`, { from, to });
  throw new DomainError("INVALID_TRANSITION", `Approval request cannot move from ${from} to ${to}`, { from, to });
}

/** An unanswered request past `expiresAt` counts as a rejection, never an approval (FR-043). `expiresAt = null` never expires. */
export function isExpired(expiresAt: Date | null, now: Date): boolean {
  return expiresAt !== null && expiresAt.getTime() <= now.getTime();
}

/** Expiry time of a request created at `requestedAt`; `null` when the policy never expires. */
export function expiryOf(requestedAt: Date, expiryS: number | null): Date | null {
  return expiryS === null ? null : new Date(requestedAt.getTime() + expiryS * 1000);
}
