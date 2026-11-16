import { describe, expect, it } from "vitest";
import { estimateCostUsd } from "../../src/pricing/cost.js";

describe("estimateCostUsd", () => {
  const price = { inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.4, source: "published" as const };

  it("prices input, output and cache-read tokens per million", () => {
    expect(estimateCostUsd({ inputTokens: 1_000_000, outputTokens: 500_000, cacheReadTokens: 1_000_000 }, price)).toBeCloseTo(4 + 10 + 0.4, 9);
  });

  it("prices cache-read tokens at the input rate when no cache-read price is set", () => {
    expect(estimateCostUsd({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000 }, { ...price, cacheReadPerMTok: null })).toBeCloseTo(4, 9);
  });

  it("rounds to micro-dollars", () => {
    expect(estimateCostUsd({ inputTokens: 1, outputTokens: 1 }, price)).toBe(0.000024);
  });

  it("returns null when there is no price (source none): cost is unknown, not zero", () => {
    expect(estimateCostUsd({ inputTokens: 5, outputTokens: 5 }, { inputPerMTok: null, outputPerMTok: null, cacheReadPerMTok: null, source: "none" })).toBeNull();
  });

  it("uses user-set prices exactly like published ones", () => {
    expect(estimateCostUsd({ inputTokens: 1_000_000, outputTokens: 0 }, { inputPerMTok: 1, outputPerMTok: 2, cacheReadPerMTok: null, source: "user" })).toBe(1);
  });

  it("returns zero for a free local model with explicit zero prices", () => {
    expect(estimateCostUsd({ inputTokens: 123, outputTokens: 45 }, { inputPerMTok: 0, outputPerMTok: 0, cacheReadPerMTok: null, source: "user" })).toBe(0);
  });
});
