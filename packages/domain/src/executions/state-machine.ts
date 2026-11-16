import type { ExecutionState } from "@nexus/contracts";
import { DomainError } from "../errors.js";

/** The only transitions of data-model "Execution state machine". */
export const EXECUTION_TRANSITIONS: Readonly<Record<ExecutionState, readonly ExecutionState[]>> = {
  queued: ["initializing", "cancelled", "failed"],
  initializing: ["running", "failed", "cancelled", "interrupted"],
  running: ["waiting_for_approval", "paused", "completed", "failed", "cancelled", "interrupted"],
  waiting_for_approval: ["running", "cancelled"],
  paused: ["running", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
  interrupted: [],
};

export const TERMINAL_STATES: readonly ExecutionState[] = ["completed", "failed", "cancelled", "interrupted"];

export const isTerminal = (state: ExecutionState): boolean => TERMINAL_STATES.includes(state);

export const canTransition = (from: ExecutionState, to: ExecutionState): boolean => EXECUTION_TRANSITIONS[from].includes(to);

export interface TransitionRecord {
  readonly from: ExecutionState;
  readonly to: ExecutionState;
  readonly reason?: string;
}

/** Validates a move and returns the record to persist in the `execution.state_changed` event. */
export function transition(from: ExecutionState, to: ExecutionState, reason?: string): TransitionRecord {
  if (!canTransition(from, to)) {
    throw new DomainError("INVALID_TRANSITION", `Execution cannot move from ${from} to ${to}`, { from, to });
  }
  return reason === undefined ? { from, to } : { from, to, reason };
}
