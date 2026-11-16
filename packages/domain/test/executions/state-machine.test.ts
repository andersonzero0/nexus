import { describe, expect, it } from "vitest";
import { EXECUTION_STATES } from "@nexus/contracts";
import { DomainError } from "../../src/errors.js";
import { EXECUTION_TRANSITIONS, TERMINAL_STATES, canTransition, isTerminal, transition } from "../../src/executions/state-machine.js";

const ALLOWED: Array<[string, string]> = [
  ["queued", "initializing"],
  ["queued", "cancelled"],
  ["queued", "failed"],
  ["initializing", "running"],
  ["initializing", "failed"],
  ["initializing", "cancelled"],
  ["initializing", "interrupted"],
  ["running", "waiting_for_approval"],
  ["running", "paused"],
  ["running", "completed"],
  ["running", "failed"],
  ["running", "cancelled"],
  ["running", "interrupted"],
  ["waiting_for_approval", "running"],
  ["waiting_for_approval", "cancelled"],
  ["paused", "running"],
  ["paused", "cancelled"],
];

describe("execution state machine", () => {
  it("allows exactly the transitions listed in the data model", () => {
    const actual: Array<[string, string]> = [];
    for (const from of EXECUTION_STATES) for (const to of EXECUTION_STATES) if (canTransition(from, to)) actual.push([from, to]);
    expect(actual.sort()).toEqual([...ALLOWED].sort());
  });

  it("returns the transition record for a valid move", () => {
    expect(transition("queued", "initializing", "claimed")).toEqual({ from: "queued", to: "initializing", reason: "claimed" });
    expect(transition("running", "completed")).toEqual({ from: "running", to: "completed" });
  });

  it.each(EXECUTION_STATES.flatMap((f) => EXECUTION_STATES.filter((t) => !ALLOWED.some(([a, b]) => a === f && b === t)).map((t) => [f, t] as const)))(
    "rejects %s -> %s with INVALID_TRANSITION",
    (from, to) => {
      try {
        transition(from, to);
        expect.unreachable("should have thrown");
      } catch (e) {
        expect(e).toBeInstanceOf(DomainError);
        expect((e as DomainError).code).toBe("INVALID_TRANSITION");
        expect((e as DomainError).context).toMatchObject({ from, to });
      }
    },
  );

  it("treats completed, failed, cancelled and interrupted as terminal with no way out", () => {
    expect([...TERMINAL_STATES].sort()).toEqual(["cancelled", "completed", "failed", "interrupted"]);
    for (const s of TERMINAL_STATES) {
      expect(isTerminal(s)).toBe(true);
      expect(EXECUTION_TRANSITIONS[s]).toEqual([]);
    }
    expect(isTerminal("running")).toBe(false);
    expect(isTerminal("waiting_for_approval")).toBe(false);
  });
});
