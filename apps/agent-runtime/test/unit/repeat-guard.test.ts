import { describe, expect, it } from "vitest";
import { RepeatGuard } from "../../src/step-loop/repeat-guard.js";

const call = (outcome = "same page", input: unknown = { mode: "text" }, toolKey = "browser.read_page") => [{ toolKey, input, outcome }];

describe("RepeatGuard", () => {
  it("nudges at the 3rd identical step in a row and stops at the 6th", () => {
    const g = new RepeatGuard();
    expect([1, 2, 3, 4, 5, 6].map(() => g.record(call()))).toEqual(["ok", "ok", "nudge", "ok", "ok", "stop"]);
  });

  it("a different input breaks the streak", () => {
    const g = new RepeatGuard();
    g.record(call()); g.record(call());
    expect(g.record(call("same page", { mode: "accessibility" }))).toBe("ok");
    expect(g.record(call())).toBe("ok");
  });

  it("the same call with a different result is not a repeat", () => {
    const g = new RepeatGuard();
    expect([1, 2, 3, 4].map((n) => g.record(call(`page ${String(n)}`)))).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("does not depend on the order of an input's keys", () => {
    const g = new RepeatGuard();
    g.record(call("x", { a: 1, b: 2 })); g.record(call("x", { b: 2, a: 1 }));
    expect(g.record(call("x", { a: 1, b: 2 }))).toBe("nudge");
  });

  it("compares the whole step: two calls in the same order repeat, a different order does not", () => {
    const g = new RepeatGuard();
    const ab = [...call("A", {}, "t.a"), ...call("B", {}, "t.b")];
    const ba = [...call("B", {}, "t.b"), ...call("A", {}, "t.a")];
    g.record(ab); g.record(ab);
    expect(g.record(ba)).toBe("ok");
  });

  it("ignores a step without calls", () => {
    const g = new RepeatGuard();
    g.record(call()); g.record(call());
    expect(g.record([])).toBe("ok");
    expect(g.record(call())).toBe("nudge");
  });
});
