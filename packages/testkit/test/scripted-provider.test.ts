import { describe, expect, it } from "vitest";
import { ScriptedProvider, ScriptExhaustedError } from "../src/index.js";

describe("ScriptedProvider", () => {
  it("replays turns deterministically and resolves stop reasons", () => {
    const p = ScriptedProvider.fromFile(new URL("../scripts/clock-and-calculator.json", import.meta.url).pathname);
    const t1 = p.nextTurn();
    expect(t1.stopReason).toBe("tool_use");
    expect(t1.toolCalls.map((c) => c.name)).toEqual(["calculator.evaluate", "clock.now"]);
    expect(new Set(t1.toolCalls.map((c) => c.id)).size).toBe(2);
    expect(p.nextTurn().stopReason).toBe("end_turn");
    expect(() => p.nextTurn()).toThrow(ScriptExhaustedError);
  });
  it("is deterministic across instances", () => {
    const path = new URL("../scripts/clock-and-calculator.json", import.meta.url).pathname;
    expect(ScriptedProvider.fromFile(path).nextTurn()).toEqual(ScriptedProvider.fromFile(path).nextTurn());
  });
  it("skip() fast-forwards past turns already taken, so a resumed run continues the script", () => {
    const path = new URL("../scripts/clock-and-calculator.json", import.meta.url).pathname;
    expect(ScriptedProvider.fromFile(path).skip(1).nextTurn().stopReason).toBe("end_turn");
    expect(ScriptedProvider.fromFile(path).skip(0).nextTurn().stopReason).toBe("tool_use");
    expect(() => ScriptedProvider.fromFile(path).skip(99).nextTurn()).toThrow(ScriptExhaustedError);
  });
});
