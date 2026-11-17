import { describe, expect, it } from "vitest";
import { pauseSupport } from "../../src/index.js";

describe("pause support (FR-017)", () => {
  it("every known provider kind runs on the durable step loop", () => {
    for (const k of ["anthropic", "openai_compatible", "scripted"]) expect(pauseSupport(k)).toEqual({ supported: true, reason: null });
  });
  it("an unknown or missing mechanism cannot be paused, with an explanation", () => {
    for (const k of ["something-else", null]) {
      const r = pauseSupport(k);
      expect(r.supported).toBe(false);
      expect(r.reason).toMatch(/durable suspension/);
    }
  });
});
