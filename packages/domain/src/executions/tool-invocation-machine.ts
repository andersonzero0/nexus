import type { ToolInvocationStatus } from "@nexus/contracts";
import { DomainError } from "../errors.js";

/**
 * data-model "Tool invocation state machine". `requested → failed` is the pre-execution failure path
 * (input validation, resource ambiguity — gateway steps 5–6) that never reached an adapter.
 */
export const TOOL_TRANSITIONS: Readonly<Record<ToolInvocationStatus, readonly ToolInvocationStatus[]>> = {
  requested: ["denied", "awaiting_approval", "held", "executing", "failed", "cancelled"],
  // `denied`/`failed`: the approval was granted, but the CURRENT grants/resource state no longer permit the operation.
  awaiting_approval: ["executing", "rejected", "cancelled", "denied", "failed"],
  held: ["requested", "cancelled"],
  executing: ["succeeded", "failed", "outcome_unknown"],
  denied: [],
  succeeded: [],
  failed: [],
  outcome_unknown: [],
  cancelled: [],
  rejected: [],
};

export const canTransitionTool = (from: ToolInvocationStatus, to: ToolInvocationStatus): boolean => TOOL_TRANSITIONS[from].includes(to);

export const isTerminalTool = (s: ToolInvocationStatus): boolean => TOOL_TRANSITIONS[s].length === 0;

export function transitionTool(from: ToolInvocationStatus, to: ToolInvocationStatus): ToolInvocationStatus {
  if (!canTransitionTool(from, to)) {
    throw new DomainError("INVALID_TRANSITION", `Tool invocation cannot move from ${from} to ${to}`, { from, to });
  }
  return to;
}
