import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAICompatibleEngine } from "../../src/engine/openai-compatible/openai-compatible-engine.js";
import type { EngineRequest } from "../../src/engine/port.js";

const req = (): EngineRequest => ({ modelId: "m", system: "s", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [], settings: { maxOutputTokens: 100 } as EngineRequest["settings"], signal: new AbortController().signal });
const answer = async (message: Record<string, unknown>, finish = "stop") => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ choices: [{ finish_reason: finish, message }], usage: { prompt_tokens: 1, completion_tokens: 1 } })))));
  return new OpenAICompatibleEngine({ baseUrl: "http://x/v1" }).step(req());
};
afterEach(() => { vi.unstubAllGlobals(); });

describe("a thinking model that leaves content empty (Ollama: qwen3, qwen3.5, gemma4)", () => {
  it("uses the reasoning as the reply when there is no content and no tool call, instead of ending with nothing", async () => {
    const r = await answer({ role: "assistant", content: "", reasoning: 'The title is "Example Domain".' });
    expect(r.text).toBe('The title is "Example Domain".');
    expect(r.stopReason).toBe("end_turn");
  });

  it("also reads the reasoning_content spelling", async () => {
    expect((await answer({ role: "assistant", content: null, reasoning_content: "answer" })).text).toBe("answer");
  });

  it("keeps the content as the reply and the reasoning as the thinking summary when both are there", async () => {
    const r = await answer({ role: "assistant", content: "Example Domain", reasoning: "let me think" });
    expect(r.text).toBe("Example Domain");
    expect(r.thinkingSummary).toBe("let me think");
  });

  it("never turns the reasoning into text next to a tool call", async () => {
    const r = await answer({ role: "assistant", content: "", reasoning: "I should navigate", tool_calls: [{ id: "c1", function: { name: "browser__navigate", arguments: "{}" } }] }, "tool_calls");
    expect(r.text).toBe("");
    expect(r.toolCalls).toHaveLength(1);
  });

  it("a reply with neither stays empty", async () => {
    expect((await answer({ role: "assistant", content: "" })).text).toBe("");
  });
});
