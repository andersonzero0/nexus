import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BASE_PROMPT_VERSIONS, basePromptSha256, customCopyText, estimateTokens } from "../../src/prompt/index.js";

const contract = readFileSync(new URL("../../../../specs/004-agent-prompt-memory/contracts/prompt-layers.md", import.meta.url), "utf8");
const blocks = [...contract.matchAll(/```text\n([\s\S]*?)\n```/g)].map((m) => m[1] ?? "");

describe("base prompt versions", () => {
  const v1 = BASE_PROMPT_VERSIONS[0];
  if (!v1) throw new Error("no base version");

  it("v1 is published 2026-11-23 and equals the contract texts byte for byte", () => {
    expect(v1.version).toBe(1);
    expect(v1.publishedAt).toBe("2026-11-23");
    expect(blocks).toContain(v1.core);
    expect(blocks).toContain(v1.memoryRules);
  });

  it("v1 sizes: core 349 tokens, with memory rules 476", () => {
    expect(estimateTokens(v1.core)).toBe(349);
    expect(estimateTokens(v1.core + "\n" + v1.memoryRules)).toBe(476);
  });

  it("every version stays within 600 tokens (SC-007) and versions strictly increase", () => {
    let prev = 0;
    for (const v of BASE_PROMPT_VERSIONS) {
      expect(estimateTokens(v.core + "\n" + v.memoryRules)).toBeLessThanOrEqual(600);
      expect(v.version).toBeGreaterThan(prev);
      prev = v.version;
    }
  });

  it("sha256 is stable (digest of core, blank line, memory rules)", () => {
    expect(basePromptSha256(v1)).toMatch(/^[0-9a-f]{64}$/);
    expect(basePromptSha256(v1)).toBe(basePromptSha256({ ...v1 }));
    expect(basePromptSha256(v1)).not.toBe(basePromptSha256({ ...v1, core: v1.core + " " }));
    expect(basePromptSha256(v1)).toMatchInlineSnapshot(`"5cd0cf404d5e70d48e776f3bd7c6028e469c41b59463f7791c36379df41f7144"`);
  });

  it("customCopyText includes the memory rules only for persistent agents", () => {
    expect(customCopyText(v1, true)).toBe(v1.core + "\n" + v1.memoryRules);
    expect(customCopyText(v1, false)).toBe(v1.core);
  });
});
