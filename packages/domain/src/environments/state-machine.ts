import type { EnvironmentState } from "@nexus/contracts";
import { DomainError } from "../errors.js";

/**
 * The only transitions of data-model "Environment state machine".
 * `deleting` has no successor: the row is removed once the runtime confirms.
 */
export const ENVIRONMENT_TRANSITIONS: Readonly<Record<EnvironmentState, readonly EnvironmentState[]>> = {
  creating: ["running", "stopped", "failed"], // `stopped`: created with startNow=false
  running: ["stopping", "restarting", "failed", "deleting"],
  stopping: ["stopped"],
  stopped: ["starting", "deleting"],
  starting: ["running", "failed"],
  restarting: ["running", "failed"],
  failed: ["starting", "deleting"],
  deleting: [],
};

export const canTransitionEnvironment = (from: EnvironmentState, to: EnvironmentState): boolean => ENVIRONMENT_TRANSITIONS[from].includes(to);

export interface EnvironmentTransitionRecord {
  readonly from: EnvironmentState;
  readonly to: EnvironmentState;
  readonly reason?: string;
}

export function transitionEnvironment(from: EnvironmentState, to: EnvironmentState, reason?: string): EnvironmentTransitionRecord {
  if (!canTransitionEnvironment(from, to)) {
    throw new DomainError("INVALID_TRANSITION", `Environment cannot move from ${from} to ${to}`, { from, to });
  }
  return reason === undefined ? { from, to } : { from, to, reason };
}

/** FR-025: an environment's resources are `available` only while it is `running`; grants are retained either way. */
export const resourcesAvailableIn = (state: EnvironmentState): boolean => state === "running";
