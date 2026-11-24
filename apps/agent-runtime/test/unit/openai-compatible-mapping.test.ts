import { afterEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "@nexus/contracts";
import { OpenAICompatibleEngine } from "../../src/engine/openai-compatible/openai-compatible-engine.js";
import { mapTranscriptToOpenAI } from "../../src/engine/openai-compatible/map-transcript.js";
import { EngineError } from "../../src/engine/port.js";

const user = (text: string): TranscriptEntry => ({ role: "user", content: [{ type: "text", text }] });
const assistantCalls: TranscriptEntry = {
  role: "assistant",
  content: [
    { type: "text", text: "Let me check." },
    { type: "tool_call", id: "call_1", name: "clock.now", input: { timezone: "UTC" } },
    { type: "tool_call", id: "call_2", name: "calculator.evaluate", input: { expression: "1+1" } },
  ],
};
const results: TranscriptEntry = {
  role: "tool",
  content: [
    { type: "tool_result", toolCallId: "call_1", content: [{ type: "text", text: "12:00" }] },
    { type: "tool_result", toolCallId: "call_2", content: [{ type: "text", text: "2" }], isError: false },
  ],
};

describe("OpenAI-compatible transcript mapping (R16)", () => {
  it("maps an assistant entry to text + tool_calls with encoded names and JSON arguments", () => {
    const [m] = mapTranscriptToOpenAI([assistantCalls]);
    expect(m).toEqual({
      role: "assistant",
      content: "Let me check.",
      tool_calls: [
        { id: "call_1", type: "function", function: { name: "clock__now", arguments: JSON.stringify({ timezone: "UTC" }) } },
        { id: "call_2", type: "function", function: { name: "calculator__evaluate", arguments: JSON.stringify({ expression: "1+1" }) } },
      ],
    });
  });
  it("maps each tool_result to a tool message with tool_call_id and text content", () => {
    const out = mapTranscriptToOpenAI([assistantCalls, results]);
    expect(out.slice(1)).toEqual([
      { role: "tool", tool_call_id: "call_1", content: "12:00" },
      { role: "tool", tool_call_id: "call_2", content: "2" },
    ]);
  });
  it("turns image results into a text placeholder, and adds an image_url user message only when supported", () => {
    const img: TranscriptEntry = { role: "tool", content: [{ type: "tool_result", toolCallId: "call_1", content: [{ type: "text", text: "shot" }, { type: "image", mediaType: "image/png", dataBase64: "QUJD" }] }] };
    const plain = mapTranscriptToOpenAI([assistantCalls, img]);
    expect(plain.at(-1)).toEqual({ role: "tool", tool_call_id: "call_1", content: "shot\n[image: image/png]" });
    const withImages = mapTranscriptToOpenAI([assistantCalls, img], { supportsImages: true });
    const last = withImages.at(-1);
    expect(last?.role).toBe("user");
    expect(JSON.stringify(last)).toContain("data:image/png;base64,QUJD");
  });
  it("keeps only the 3 most recent images as image_url; older ones stay as placeholders", () => {
    const step = (n: number): TranscriptEntry[] => [
      { role: "assistant", content: [{ type: "tool_call", id: `s${String(n)}`, name: "browser.screenshot", input: {} }] },
      { role: "tool", content: [{ type: "tool_result", toolCallId: `s${String(n)}`, content: [{ type: "text", text: `shot ${String(n)}` }, { type: "image", mediaType: "image/png", dataBase64: `IMG${String(n)}` }] }] },
    ];
    const out = JSON.stringify(mapTranscriptToOpenAI([user("go"), ...[1, 2, 3, 4, 5].flatMap(step)], { supportsImages: true }));
    for (const n of [1, 2]) expect(out).not.toContain(`base64,IMG${String(n)}`);
    for (const n of [3, 4, 5]) expect(out).toContain(`base64,IMG${String(n)}`);
    expect(out.match(/image_url/g)).toHaveLength(3 * 2); // each part names image_url twice: the type and the key
    expect(out).toContain("shot 1\\n[image: image/png]"); // the old ones keep their placeholder text
    const two = JSON.stringify(mapTranscriptToOpenAI([user("go"), ...[1, 2, 3].flatMap(step)], { supportsImages: true, maxImages: 2 }));
    expect(two).not.toContain("base64,IMG1");
    expect(two).toContain("base64,IMG2");
  });
  it("drops opaque blocks and opaque-only entries", () => {
    const out = mapTranscriptToOpenAI([user("hi"), { role: "assistant", content: [{ type: "opaque", provider: "anthropic", data: { sig: "x" } }, { type: "text", text: "hello" }] }, { role: "assistant", content: [{ type: "opaque", provider: "anthropic", data: 1 }] }]);
    expect(out).toEqual([{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }]);
  });
  it("merges adjacent user entries", () => {
    const out = mapTranscriptToOpenAI([user("first"), user("second")]);
    expect(out).toEqual([{ role: "user", content: "first\n\nsecond" }]);
  });
  it("keeps assistant(tool_calls) → tool(results) → user(injected) in order", () => {
    const out = mapTranscriptToOpenAI([user("go"), assistantCalls, results, user("also check D")]);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "tool", "tool", "user"]);
    expect(out.at(-1)).toEqual({ role: "user", content: "also check D" });
  });
  it("skips system entries (the engine sends its own system message)", () => {
    expect(mapTranscriptToOpenAI([{ role: "system", content: [{ type: "text", text: "s" }] }, user("x")])).toEqual([{ role: "user", content: "x" }]);
  });
});

describe("OpenAI-compatible engine errors (R16)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const engine = new OpenAICompatibleEngine({ baseUrl: "http://127.0.0.1:11434/v1" });
  const req = { modelId: "m", system: "s", messages: [user("hi")], tools: [], settings: { maxOutputTokens: 100 } as never, signal: new AbortController().signal };
  const stub = (status: number, body: unknown): void => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }))));
  };
  const fail = async (): Promise<EngineError> => {
    try { await engine.step(req); } catch (e) { if (e instanceof EngineError) return e; throw e; }
    throw new Error("expected a failure");
  };

  it("sends valid OpenAI messages (no raw NEXUS blocks)", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    await engine.step({ ...req, messages: [user("go"), assistantCalls, results] });
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [unknown, { body: string }])[1].body) as { messages: Array<{ role: string; content: unknown }> };
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool"]);
    expect(JSON.stringify(body.messages)).not.toContain("tool_result");
    expect(JSON.stringify(body.messages)).not.toContain('"type":"tool_call"');
  });
  for (const message of [
    "the prompt exceeds the context length of this model",
    "input is too long for the model",
    "requested tokens exceeds the available context size (4096)",
    "This model's maximum context length is 8192 tokens",
  ]) {
    it(`maps "${message.slice(0, 40)}…" to a non-retryable CONTEXT_WINDOW_EXCEEDED`, async () => {
      stub(400, { error: { message } });
      const e = await fail();
      expect(e.code).toBe("CONTEXT_WINDOW_EXCEEDED");
      expect(e.retryable).toBe(false);
      expect(e.message).toContain(message.slice(0, 20));
    });
  }
  it("understands Ollama's string error body", async () => {
    stub(400, { error: "prompt too long; exceeded max context length by 12 tokens" });
    expect((await fail()).code).toBe("CONTEXT_WINDOW_EXCEEDED");
  });
  it("keeps other 400s as PROVIDER_ERROR with the provider's message, 5xx and 429 retryable", async () => {
    stub(400, { error: { message: "invalid message format" } });
    const bad = await fail();
    expect(bad).toMatchObject({ code: "PROVIDER_ERROR", retryable: false });
    expect(bad.message).toBe("invalid message format");
    stub(503, "overloaded");
    expect(await fail()).toMatchObject({ code: "PROVIDER_ERROR", retryable: true });
    stub(429, { error: { message: "slow down" } });
    expect(await fail()).toMatchObject({ retryable: true });
  });
});
