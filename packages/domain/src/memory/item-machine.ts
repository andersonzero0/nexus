import type { MemoryType } from "@nexus/contracts";

/**
 * The memory item state machine (data-model.md "State machine", FR-036–FR-041). Pure: callers pass what they know and store the result.
 * Only `active` items are injected or returned by search; a `pending` item waits for the owner (or is a quarantined copy of untrusted text).
 */
export type MemoryStatus = "active" | "pending";
export type PendingReason = "lesson_review" | "verbatim_output";

export interface ItemState {
  readonly status: MemoryStatus;
  readonly pendingReason: PendingReason | null;
}

export const ACTIVE: ItemState = { status: "active", pendingReason: null };

export interface AgentWriteInput {
  /** The type the item will have after the write. */
  readonly type: MemoryType;
  /** `update` only: the type before the write (changing an approved lesson sends it back to review). */
  readonly previousType?: MemoryType | undefined;
  /** The agent text shares ≥ 80 consecutive characters with untrusted output (any type, any setting). */
  readonly verbatim: boolean;
  /** The agent's lesson-review setting. */
  readonly lessonReview: boolean;
}

/**
 * What an AGENT's save or update becomes. Quarantine of copied untrusted text wins over everything; otherwise a lesson (or a change of a
 * lesson) waits for review when the owner asked for it; anything else is active at once.
 */
export function afterAgentWrite(i: AgentWriteInput): ItemState {
  if (i.verbatim) return { status: "pending", pendingReason: "verbatim_output" };
  if (i.lessonReview && (i.type === "lesson" || i.previousType === "lesson")) return { status: "pending", pendingReason: "lesson_review" };
  return ACTIVE;
}

/** Owner add, edit, teach, approve and edit-and-approve: always active (an owner edit never produces `pending`). */
export const afterOwnerWrite = (): ItemState => ACTIVE;

/** Owner approval: only a pending item can be approved. */
export function approve(state: ItemState): ItemState {
  if (state.status !== "pending") throw new Error("only a pending item can be approved");
  return ACTIVE;
}
