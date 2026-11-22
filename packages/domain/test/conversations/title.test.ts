import { describe, expect, it } from "vitest";
import { autoTitle } from "../../src/conversations/title.js";

describe("autoTitle", () => {
  it("collapses whitespace and keeps short text as is", () => {
    expect(autoTitle("  hello \n\n  world\t!  ")).toBe("hello world !");
  });
  it("cuts at 60 chars and marks the cut", () => {
    const t = autoTitle("a".repeat(100));
    expect(t).toBe(`${"a".repeat(60)}…`);
    expect(t.length).toBe(61);
  });
  it("keeps exactly 60 chars without a mark", () => {
    expect(autoTitle("b".repeat(60))).toBe("b".repeat(60));
  });
  it("never splits a surrogate pair and never returns empty", () => {
    const t = autoTitle("😀".repeat(70));
    expect(Array.from(t).length).toBe(61);
    expect(autoTitle("   \n ").length).toBeGreaterThanOrEqual(1);
  });
  it("always lands in 1–120 chars", () => {
    for (const s of ["x", "x ".repeat(500), "\n\n", "ü".repeat(500)]) {
      const t = autoTitle(s);
      expect(t.length).toBeGreaterThanOrEqual(1);
      expect(t.length).toBeLessThanOrEqual(120);
    }
  });
});
