import { DomainError } from "../errors.js";

/** data-model "conversation_handoffs" state machine. A retry is a NEW row, never a transition out of a final state. */
export const HANDOFF_STATES = ["generating", "ready", "failed", "cancelled", "confirmed"] as const;
export type HandoffState = (typeof HANDOFF_STATES)[number];

export const HANDOFF_TRANSITIONS: Readonly<Record<HandoffState, readonly HandoffState[]>> = {
  generating: ["ready", "failed", "cancelled"],
  ready: ["confirmed", "cancelled"],
  failed: [],
  cancelled: [],
  confirmed: [],
};

export const canTransitionHandoff = (from: HandoffState, to: HandoffState): boolean => HANDOFF_TRANSITIONS[from].includes(to);
export const isFinalHandoff = (s: HandoffState): boolean => HANDOFF_TRANSITIONS[s].length === 0;

export function transitionHandoff(from: HandoffState, to: HandoffState): HandoffState {
  if (!canTransitionHandoff(from, to)) throw new DomainError("INVALID_TRANSITION", `A handoff cannot move from ${from} to ${to}`, { from, to });
  return to;
}
