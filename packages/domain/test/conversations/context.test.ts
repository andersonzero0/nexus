import { describe, expect, it } from "vitest";
import {
  computeMeter, contextTokensOf, estimateMessageTokens, estimatePromptTokens, limitTokens, promptGuard, shouldRefuse, sumCost,
} from "../../src/conversations/context.js";

const meter = (used: number, window: number | null, source: "provider" | "runtime_probe" | "assumed_default" | null) =>
  computeMeter({ usedTokens: used, windowTokens: window, windowSource: source, costUsd: 0, costPartial: false, measuredModelId: "m" });

describe("context meter", () => {
  it("usedTokens = input + cacheRead + output", () => {
    expect(contextTokensOf({ inputTokens: 100, outputTokens: 20 })).toBe(120);
    expect(contextTokensOf({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 30 })).toBe(150);
  });
  it("share = used / window and suggests a handoff from 60 %", () => {
    expect(meter(1199, 2000, "provider").suggestHandoff).toBe(false);
    expect(meter(1200, 2000, "provider").suggestHandoff).toBe(true);
    expect(meter(1000, 2000, "provider").share).toBe(0.5);
    expect(meter(2500, 2000, "provider").share).toBe(1.25);
  });
  it("limitTokens: 90 % of a probed or assumed window, the window itself from the provider, null when unknown", () => {
    expect(limitTokens(4096, "assumed_default")).toBe(3686);
    expect(limitTokens(4096, "runtime_probe")).toBe(3686);
    expect(limitTokens(2000, "provider")).toBe(2000);
    expect(limitTokens(null, null)).toBeNull();
    expect(limitTokens(null, "provider")).toBeNull();
    expect(meter(10, 4096, "assumed_default").limitTokens).toBe(3686);
  });
  it("an unknown window gives no share, no limit, no suggestion, no refusal", () => {
    const m = meter(999_999, null, null);
    expect(m.share).toBeNull();
    expect(m.limitTokens).toBeNull();
    expect(m.windowSource).toBeNull();
    expect(m.suggestHandoff).toBe(false);
    expect(shouldRefuse(m, 1_000_000)).toBe(false);
  });
  it("carries the model that measured it", () => {
    expect(meter(1, 100, "provider").measuredModelId).toBe("m");
  });
  it("estimates a message as ceil(chars / 4) + 8 and refuses when used + estimate reaches the limit", () => {
    expect(estimateMessageTokens("")).toBe(8);
    expect(estimateMessageTokens("abcde")).toBe(10);
    const m = meter(1900, 2000, "provider");
    expect(shouldRefuse(m, 99)).toBe(false);
    expect(shouldRefuse(m, 100)).toBe(true);
    expect(shouldRefuse(m, 5000)).toBe(true);
  });
  it("sums costs and flags an unknown price", () => {
    expect(sumCost([{ costUsd: 0.1 }, { costUsd: 0.2 }])).toEqual({ costUsd: 0.3, costPartial: false });
    expect(sumCost([{ costUsd: 0.1 }, { costUsd: null }])).toEqual({ costUsd: 0.1, costPartial: true });
    expect(sumCost([])).toEqual({ costUsd: 0, costPartial: false });
  });
});

describe("prompt guard (runtime, R9)", () => {
  it("estimates ceil(chars × ratio), 1/3 without calibration", () => {
    expect(estimatePromptTokens(900)).toBe(300);
    expect(estimatePromptTokens(901)).toBe(301);
    expect(estimatePromptTokens(1000, 0.25)).toBe(250);
    expect(estimatePromptTokens(1000, null)).toBe(334);
  });
  it("blocks a probed or assumed window at 90 %", () => {
    // limit = floor(0.9 × 4096) = 3686 → 11058 chars × 1/3 = 3686
    expect(promptGuard({ promptChars: 11_058, windowTokens: 4096, windowSource: "assumed_default" }).blocked).toBe(true);
    expect(promptGuard({ promptChars: 11_055, windowTokens: 4096, windowSource: "assumed_default" }).blocked).toBe(false);
    expect(promptGuard({ promptChars: 11_058, windowTokens: 4096, windowSource: "runtime_probe" }).blocked).toBe(true);
  });
  it("never blocks for a provider-reported or unknown window", () => {
    expect(promptGuard({ promptChars: 10_000_000, windowTokens: 4096, windowSource: "provider" }).blocked).toBe(false);
    expect(promptGuard({ promptChars: 10_000_000, windowTokens: null, windowSource: null }).blocked).toBe(false);
  });
  it("a calibrated ratio moves the block point", () => {
    expect(promptGuard({ promptChars: 11_058, tokensPerChar: 0.25, windowTokens: 4096, windowSource: "assumed_default" }).blocked).toBe(false);
    expect(promptGuard({ promptChars: 14_744, tokensPerChar: 0.25, windowTokens: 4096, windowSource: "assumed_default" }).blocked).toBe(true);
  });
  it("with a calibrated ratio the guard fires within 5 percentage points of where the meter reaches the limit", () => {
    const window = 4096;
    const ratio = 0.27; // tokens per char as the provider reports it
    const limit = limitTokens(window, "runtime_probe") ?? 0;
    // chars at which the provider-reported usage would reach the limit
    const exactChars = limit / ratio;
    const firstBlocked = (() => {
      for (let chars = Math.floor(exactChars * 0.5); chars < exactChars * 2; chars += 1) {
        if (promptGuard({ promptChars: chars, tokensPerChar: ratio, windowTokens: window, windowSource: "runtime_probe" }).blocked) return chars;
      }
      return Infinity;
    })();
    expect(Math.abs(firstBlocked - exactChars) / exactChars).toBeLessThan(0.05);
  });
});
