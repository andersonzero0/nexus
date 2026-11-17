import { describe, expect, it } from "vitest";
import { TOOL_INVOCATION_STATUSES } from "@nexus/contracts";
import { DomainError } from "../../src/errors.js";
import { canTransitionTool, isTerminalTool, transitionTool } from "../../src/executions/tool-invocation-machine.js";

const ALLOWED: Array<[string, string]> = [
  ["requested", "denied"],
  ["requested", "awaiting_approval"],
  ["requested", "held"],
  ["requested", "executing"],
  ["requested", "failed"], // pre-execution failure (invalid input, resource ambiguity)
  ["requested", "cancelled"],
  ["awaiting_approval", "executing"],
  ["awaiting_approval", "rejected"],
  ["awaiting_approval", "cancelled"],
  ["awaiting_approval", "denied"],
  ["awaiting_approval", "failed"],
  ["held", "requested"],
  ["held", "cancelled"],
  ["executing", "succeeded"],
  ["executing", "failed"],
  ["executing", "outcome_unknown"],
];

describe("tool invocation state machine", () => {
  it("allows exactly the documented transitions", () => {
    const actual: Array<[string, string]> = [];
    for (const f of TOOL_INVOCATION_STATUSES) for (const t of TOOL_INVOCATION_STATUSES) if (canTransitionTool(f, t)) actual.push([f, t]);
    expect(actual.sort()).toEqual([...ALLOWED].sort());
  });

  it("throws INVALID_TRANSITION otherwise (e.g. a denied call can never execute)", () => {
    expect(() => transitionTool("denied", "executing")).toThrowError(DomainError);
    expect(() => transitionTool("succeeded", "failed")).toThrowError(/cannot move/);
    expect(() => transitionTool("requested", "succeeded")).toThrowError(DomainError);
  });

  it("marks terminal statuses", () => {
    for (const s of ["denied", "succeeded", "failed", "outcome_unknown", "cancelled", "rejected"] as const) expect(isTerminalTool(s)).toBe(true);
    for (const s of ["requested", "awaiting_approval", "held", "executing"] as const) expect(isTerminalTool(s)).toBe(false);
  });
});
