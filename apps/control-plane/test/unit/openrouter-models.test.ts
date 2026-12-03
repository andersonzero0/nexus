import { describe, expect, it } from "vitest";
import { isOpenRouter, openRouterModels } from "../../src/modules/providers/verifiers/openai-compatible.verifier.js";

const entry = (o: Record<string, unknown>) => ({ id: "a/b", name: "A: B", context_length: 8000, architecture: { input_modalities: ["text"], output_modalities: ["text"] }, top_provider: { context_length: 8000, max_completion_tokens: 2000 }, supported_parameters: ["tools", "temperature"], ...o });

describe("OpenRouter model list", () => {
  it("recognizes the host and nothing that only contains it", () => {
    expect(isOpenRouter("https://openrouter.ai/api/v1")).toBe(true);
    expect(isOpenRouter("https://openrouter.ai.evil.example/api/v1")).toBe(false);
    expect(isOpenRouter("http://127.0.0.1:11434/v1")).toBe(false);
    expect(isOpenRouter("not a url")).toBe(false);
  });

  it("takes the window, the output cap, the name and image input from the list", () => {
    const m = openRouterModels({ data: [entry({ architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] }, top_provider: { context_length: 1_000_000, max_completion_tokens: 524_288 } })] });
    expect(m).toEqual([{ modelId: "a/b", displayName: "A: B", contextWindow: 1_000_000, contextWindowSource: "provider", maxOutputTokens: 524_288, supportsVision: true }]);
  });

  it("falls back to context_length and says no vision for a text-only model", () => {
    const m = openRouterModels({ data: [entry({ top_provider: null })] });
    expect(m?.[0]).toMatchObject({ contextWindow: 8000, supportsVision: false });
  });

  it("leaves out models that cannot call tools or do not answer in text", () => {
    const m = openRouterModels({ data: [entry({ id: "keep" }), entry({ id: "no-tools", supported_parameters: ["temperature"] }), entry({ id: "image-out", architecture: { input_modalities: ["text"], output_modalities: ["image"] } })] });
    expect(m?.map((x) => x.modelId)).toEqual(["keep"]);
  });

  it("is undefined for a body that is not a model list", () => {
    expect(openRouterModels({ nope: true })).toBeUndefined();
  });
});
