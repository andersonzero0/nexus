import { describe, expect, it } from "vitest";
import { assemblePrompt, excerptCharsFor, type AssembleInput, type ReductionStep } from "../../src/prompt/index.js";

const noTools = { sent: [], leftOut: [], aids: [] };
const base = (over: Partial<AssembleInput> = {}): AssembleInput => ({
  base: null, card: null, memory: null, instructions: "Do the thing.", tools: noTools,
  window: { tokens: null, source: null }, firstUserEntry: "hi", ...over,
});

describe("assemblePrompt", () => {
  it("joins layers with a blank line in order base+context, card, memory, instructions", () => {
    const r = assemblePrompt(base({ base: { text: "BASE", contextLine: "CTX" }, card: "CARD", memory: { text: "MEM", refs: [3, 1] } }));
    expect(r.system).toBe("BASE\nCTX\n\nCARD\n\nMEM\n\nDo the thing.");
    expect(r.layers.map((l) => l.kind)).toEqual(["base", "context", "card", "memory", "instructions"]);
    expect(r.memoryRefs).toEqual([3, 1]);
    expect(r.totalTokens).toBe(r.layers.reduce((n, l) => n + l.tokens, 0));
  });

  it("omits null layers; all null → system is exactly the instructions (FR-002)", () => {
    expect(assemblePrompt(base()).system).toBe("Do the thing.");
    expect(assemblePrompt(base({ card: "CARD" })).system).toBe("CARD\n\nDo the thing.");
  });

  it("empty instructions add no trailing separator", () => {
    expect(assemblePrompt(base({ instructions: "", card: "CARD" })).system).toBe("CARD");
    expect(assemblePrompt(base({ instructions: "" })).system).toBe("");
  });

  it("fit check: estimate(chars of system + tools JSON + first entry, 1/3) < limit", () => {
    const text = "x".repeat(3000);
    const tight = assemblePrompt(base({ instructions: text, window: { tokens: 1000, source: "provider" } }));
    expect(tight.fits).toBe(false);
    expect(tight.limitTokens).toBe(1000);
    const roomy = assemblePrompt(base({ instructions: text, window: { tokens: 100_000, source: "provider" } }));
    expect(roomy.fits).toBe(true);
  });

  it("unknown window → no refusal and the default excerpt size", () => {
    const r = assemblePrompt(base({ instructions: "x".repeat(1_000_000) }));
    expect(r.fits).toBe(true);
    expect(r.limitTokens).toBeNull();
    expect(r.excerptChars).toBe(3200);
  });

  it("excerpt chars = 4 × min(800, floor(10% window))", () => {
    expect(excerptCharsFor(4000)).toBe(1600);
    expect(excerptCharsFor(100_000)).toBe(3200);
    expect(excerptCharsFor(null)).toBe(3200);
  });

  it("reduction steps run in order until it fits and are recorded; base and instructions are never cut", () => {
    const memText = "m".repeat(2000);
    const step: ReductionStep = (s) => (s.memory ? { state: { ...s, memory: null }, label: "memory_trimmed:1" } : null);
    const r = assemblePrompt(base({
      base: { text: "BASE", contextLine: "CTX" }, memory: { text: memText, refs: [1] }, instructions: "keep me",
      window: { tokens: 500, source: "provider" }, reductionSteps: [step],
    }));
    expect(r.reductions).toEqual(["memory_trimmed:1"]);
    expect(r.system).toBe("BASE\nCTX\n\nkeep me");
    expect(r.fits).toBe(true);
  });

  it("still does not fit when nothing more can be reduced → fits false, instructions intact", () => {
    const r = assemblePrompt(base({ instructions: "y".repeat(9000), window: { tokens: 500, source: "provider" }, reductionSteps: [() => null] }));
    expect(r.fits).toBe(false);
    expect(r.system).toBe("y".repeat(9000));
  });

  it("is deterministic for equal inputs", () => {
    const input = base({ base: { text: "B", contextLine: "C" }, card: "K", memory: { text: "M", refs: [1] } });
    const first = assemblePrompt(input);
    for (let i = 0; i < 100; i++) expect(assemblePrompt(input)).toEqual(first);
  });
});
