import { describe, expect, it } from "vitest";
import { CONTEXT_LINE_MAX_TOKENS, estimateTokens, renderContextLine } from "../../src/prompt/index.js";

describe("context line", () => {
  const now = new Date("2026-11-23T15:00:00Z");

  it("renders the minimal line with an English weekday and no time of day", () => {
    expect(renderContextLine({ now, timezone: "UTC" })).toBe("Today: Monday, 2026-11-23 (UTC).");
  });

  it("adds optional parts only when set, in order", () => {
    expect(renderContextLine({ now, timezone: "UTC", addressAs: "Ana", language: "Portuguese (Brazil)", units: "metric" })).toBe(
      'Today: Monday, 2026-11-23 (UTC). Address the owner as "Ana". Owner\'s preferred language: Portuguese (Brazil). Units: metric.',
    );
    expect(renderContextLine({ now, timezone: "UTC", units: "imperial" })).toBe("Today: Monday, 2026-11-23 (UTC). Units: imperial.");
    expect(renderContextLine({ now, timezone: "UTC", addressAs: null, language: null, units: null })).toBe("Today: Monday, 2026-11-23 (UTC).");
  });

  it("computes the date in the given timezone across a midnight boundary", () => {
    const t = new Date("2026-11-24T02:00:00Z");
    expect(renderContextLine({ now: t, timezone: "UTC" })).toContain("Tuesday, 2026-11-24");
    expect(renderContextLine({ now: t, timezone: "America/Sao_Paulo" })).toContain("Monday, 2026-11-23 (America/Sao_Paulo)");
  });

  it("stays within the 40-token budget with every field set to typical values", () => {
    const line = renderContextLine({ now, timezone: "America/Argentina/Buenos_Aires", addressAs: "Dr. Silva", language: "Portuguese (Brazil)", units: "imperial" });
    expect(estimateTokens(line)).toBeLessThanOrEqual(CONTEXT_LINE_MAX_TOKENS);
  });
});
