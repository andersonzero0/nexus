import { describe, expect, it } from "vitest";
import { contentNormSha256, normalizeMemoryText } from "../../src/memory/index.js";

describe("memory normalization", () => {
  it("lowercases, trims and collapses whitespace", () => {
    expect(normalizeMemoryText("  Use  PDF\n")).toBe("use pdf");
    expect(normalizeMemoryText("A\t\tb\r\nC")).toBe("a b c");
  });
  it("hashes equal for equivalent text and different otherwise", () => {
    expect(contentNormSha256("  Use  PDF\n")).toBe(contentNormSha256("use pdf"));
    expect(contentNormSha256("use pdf")).toMatch(/^[0-9a-f]{64}$/);
    expect(contentNormSha256("use pdf")).not.toBe(contentNormSha256("use docx"));
  });
});
