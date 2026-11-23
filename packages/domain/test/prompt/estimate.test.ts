import { describe, expect, it } from "vitest";
import { estimateTokens } from "../../src/prompt/index.js";

describe("estimateTokens", () => {
  it("is ceil(length / 4)", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("x".repeat(401))).toBe(101);
  });
});
