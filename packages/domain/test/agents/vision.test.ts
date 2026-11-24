import { describe, expect, it } from "vitest";
import { guessVision } from "../../src/index.js";

describe("guessVision", () => {
  it.each([
    ["qwen2.5-vl-7b-instruct-abliterated", "openai_compatible", true],
    ["llava:13b", "openai_compatible", true],
    ["llama3.2-vision:11b", "openai_compatible", true],
    ["gemma3:12b", "openai_compatible", true],
    ["qwen2.5:3b", "openai_compatible", false],
    ["abliterated-mimo-v2.6-distill-qwen-9b", "openai_compatible", false],
    ["claude-sonnet-5-5", "anthropic", true],
    ["some-unknown-model", "scripted", false],
  ])("%s on %s -> %s", (modelId, providerKind, expected) => {
    expect(guessVision(modelId, providerKind)).toBe(expected);
  });
});
