import { describe, expect, it } from "vitest";
import { DomainError } from "../../src/errors.js";
import { MESSAGE_STATES, canTransitionMessage, isFinalMessage, transitionMessage } from "../../src/conversations/message-machine.js";

const ALLOWED = [
  ["new", "delivered"],
  ["new", "pending"],
  ["pending", "delivered"],
  ["pending", "discarded"],
];

describe("message state machine", () => {
  it("allows exactly the documented transitions", () => {
    const actual: string[][] = [];
    for (const f of MESSAGE_STATES) for (const t of MESSAGE_STATES) if (canTransitionMessage(f, t)) actual.push([f, t]);
    expect(actual.sort()).toEqual([...ALLOWED].sort());
  });
  it("throws INVALID_TRANSITION otherwise; delivered and discarded are final", () => {
    expect(() => transitionMessage("delivered", "pending")).toThrowError(DomainError);
    expect(() => transitionMessage("discarded", "delivered")).toThrowError(/cannot move/);
    expect(() => transitionMessage("new", "discarded")).toThrowError(DomainError);
    expect(transitionMessage("pending", "discarded")).toBe("discarded");
    expect(isFinalMessage("delivered")).toBe(true);
    expect(isFinalMessage("discarded")).toBe(true);
    expect(isFinalMessage("pending")).toBe(false);
  });
});
