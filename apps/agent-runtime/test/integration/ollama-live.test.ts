import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "@nexus/contracts";
import { OpenAICompatibleEngine } from "../../src/engine/openai-compatible/openai-compatible-engine.js";

/** Opt-in (R16, F1): `RUN_OLLAMA_TESTS=1 pnpm --filter @nexus/agent-runtime test:integration -- ollama-live`. Needs Ollama with qwen2.5:3b. */
const run = process.env["RUN_OLLAMA_TESTS"] === "1";

describe.skipIf(!run)("live Ollama: tool transcript replay (R16)", () => {
  it("a two-step tool use followed by a request that replays the transcript succeeds with no 'invalid message format'", async () => {
    const engine = new OpenAICompatibleEngine({ baseUrl: "http://127.0.0.1:11434/v1" });
    const tools = [{ key: "calculator.evaluate", description: "Evaluate an arithmetic expression", inputSchema: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"] } }];
    const base = { modelId: "qwen2.5:3b", system: "You are a terse assistant. Use the calculator for arithmetic.", tools, settings: { maxOutputTokens: 200 } as never, signal: new AbortController().signal };
    const transcript: TranscriptEntry[] = [{ role: "user", content: [{ type: "text", text: "What is 17 * 23? Use the calculator tool." }] }];

    const first = await engine.step({ ...base, messages: transcript });
    expect(first.toolCalls.length + (first.text ? 1 : 0)).toBeGreaterThan(0);
    // Whatever the small model does, replay a well-formed tool exchange and ask again.
    const call = first.toolCalls[0] ?? { id: "call_0", name: "calculator.evaluate", input: { expression: "17 * 23" } };
    transcript.push({ role: "assistant", content: [{ type: "tool_call", id: call.id, name: call.name, input: call.input }] });
    transcript.push({ role: "tool", content: [{ type: "tool_result", toolCallId: call.id, content: [{ type: "text", text: "391" }] }] });
    const second = await engine.step({ ...base, messages: transcript });
    expect(second.usage.inputTokens).toBeGreaterThan(0);

    transcript.push({ role: "assistant", content: [{ type: "text", text: second.text || "391" }] });
    transcript.push({ role: "user", content: [{ type: "text", text: "Thanks. Repeat the number only." }] });
    const third = await engine.step({ ...base, messages: transcript });
    expect(third.text.length + third.toolCalls.length).toBeGreaterThan(0);
  }, 180_000);
});
