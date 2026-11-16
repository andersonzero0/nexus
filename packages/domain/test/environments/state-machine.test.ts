import { ENVIRONMENT_STATES } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { DomainError } from "../../src/errors.js";
import { ENVIRONMENT_TRANSITIONS, canTransitionEnvironment, resourcesAvailableIn, transitionEnvironment } from "../../src/environments/state-machine.js";

const ALLOWED: Array<[string, string]> = [
  ["creating", "running"],
  ["creating", "stopped"],
  ["creating", "failed"],
  ["running", "stopping"],
  ["stopping", "stopped"],
  ["stopped", "starting"],
  ["starting", "running"],
  ["starting", "failed"],
  ["running", "restarting"],
  ["restarting", "running"],
  ["restarting", "failed"],
  ["running", "failed"],
  ["failed", "starting"],
  ["stopped", "deleting"],
  ["failed", "deleting"],
  ["running", "deleting"],
];

describe("environment state machine (data-model)", () => {
  it("allows exactly the documented transitions", () => {
    const actual: Array<[string, string]> = [];
    for (const from of ENVIRONMENT_STATES) for (const to of ENVIRONMENT_TRANSITIONS[from]) actual.push([from, to]);
    expect(actual.map((p) => p.join(">")).sort()).toEqual(ALLOWED.map((p) => p.join(">")).sort());
  });

  it("rejects every other transition with INVALID_TRANSITION", () => {
    for (const from of ENVIRONMENT_STATES) {
      for (const to of ENVIRONMENT_STATES) {
        if (ALLOWED.some(([f, t]) => f === from && t === to)) {
          expect(canTransitionEnvironment(from, to)).toBe(true);
          continue;
        }
        expect(canTransitionEnvironment(from, to)).toBe(false);
        expect(() => transitionEnvironment(from, to)).toThrowError(DomainError);
      }
    }
  });

  it("carries the reason into the record", () => {
    expect(transitionEnvironment("starting", "failed", "container exited")).toEqual({ from: "starting", to: "failed", reason: "container exited" });
    expect(transitionEnvironment("stopped", "starting")).toEqual({ from: "stopped", to: "starting" });
  });

  it("has no transitions out of deleting (the row is removed)", () => {
    expect(ENVIRONMENT_TRANSITIONS.deleting).toEqual([]);
  });

  it("resources are available only while running; leaving running makes them unavailable (FR-025)", () => {
    expect(resourcesAvailableIn("running")).toBe(true);
    for (const s of ENVIRONMENT_STATES.filter((x) => x !== "running")) expect(resourcesAvailableIn(s)).toBe(false);
  });
});
