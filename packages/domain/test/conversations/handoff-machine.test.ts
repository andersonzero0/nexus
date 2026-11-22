import { describe, expect, it } from "vitest";
import { DomainError } from "../../src/errors.js";
import { HANDOFF_STATES, canTransitionHandoff, isFinalHandoff, transitionHandoff } from "../../src/conversations/handoff-machine.js";

const ALLOWED = [["generating", "ready"], ["generating", "failed"], ["generating", "cancelled"], ["ready", "confirmed"], ["ready", "cancelled"]];

describe("handoff state machine", () => {
  it("allows exactly the documented transitions", () => {
    const actual: string[][] = [];
    for (const f of HANDOFF_STATES) for (const t of HANDOFF_STATES) if (canTransitionHandoff(f, t)) actual.push([f, t]);
    expect(actual.sort()).toEqual([...ALLOWED].sort());
  });
  it("failed, cancelled and confirmed are final: a retry is a new row", () => {
    for (const s of ["failed", "cancelled", "confirmed"] as const) {
      expect(isFinalHandoff(s)).toBe(true);
      expect(() => transitionHandoff(s, "generating")).toThrowError(DomainError);
    }
    expect(isFinalHandoff("generating")).toBe(false);
    expect(() => transitionHandoff("generating", "confirmed")).toThrowError(/cannot move/);
    expect(transitionHandoff("ready", "confirmed")).toBe("confirmed");
  });
});
