import { afterEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEntry } from "@nexus/contracts";
import { OpenAICompatibleEngine } from "../../src/engine/openai-compatible/openai-compatible-engine.js";
import type { EngineRequest } from "../../src/engine/port.js";

const shot: TranscriptEntry[] = [
  { role: "user", content: [{ type: "text", text: "look at the page" }] },
  { role: "assistant", content: [{ type: "tool_call", id: "c1", name: "browser.screenshot", input: {} }] },
  { role: "tool", content: [{ type: "tool_result", toolCallId: "c1", content: [{ type: "text", text: "shot" }, { type: "image", mediaType: "image/png", dataBase64: "QUJD" }] }] },
];
const req = (over: Partial<EngineRequest>): EngineRequest => ({
  modelId: "m", system: "s", messages: shot, tools: [], settings: { maxOutputTokens: 100 } as EngineRequest["settings"], signal: new AbortController().signal, ...over,
});
const sentBody = async (over: Partial<EngineRequest>): Promise<string> => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))));
  vi.stubGlobal("fetch", fetchMock);
  await new OpenAICompatibleEngine({ baseUrl: "http://x/v1" }).step(req(over));
  return (fetchMock.mock.calls[0] as unknown as [unknown, { body: string }])[1].body;
};
afterEach(() => { vi.unstubAllGlobals(); });

describe("OpenAI-compatible engine: images by model vision", () => {
  it("sends image_url when imageMode is native", async () => {
    expect(await sentBody({ imageMode: "native" })).toContain("data:image/png;base64,QUJD");
  });
  it("sends only the most recent maxImages images; the older ones become placeholders", async () => {
    const two: TranscriptEntry[] = [
      { role: "user", content: [{ type: "text", text: "look" }] },
      { role: "assistant", content: [{ type: "tool_call", id: "c1", name: "desktop.screenshot", input: {} }] },
      { role: "tool", content: [{ type: "tool_result", toolCallId: "c1", content: [{ type: "image", mediaType: "image/png", dataBase64: "T0xE" }] }] },
      { role: "assistant", content: [{ type: "tool_call", id: "c2", name: "desktop.mouse", input: {} }] },
      { role: "tool", content: [{ type: "tool_result", toolCallId: "c2", content: [{ type: "image", mediaType: "image/png", dataBase64: "TkVX" }] }] },
    ];
    const body = await sentBody({ messages: two, imageMode: "native", maxImages: 1 });
    expect(body).toContain("data:image/png;base64,TkVX");
    expect(body).not.toContain("data:image/png;base64,T0xE");
    expect(body).toContain("[image: image/png]");
  });
  it("sends only a placeholder when imageMode is placeholder or absent", async () => {
    const placeholder = await sentBody({ imageMode: "placeholder" });
    expect(placeholder).not.toContain("image_url");
    expect(placeholder).toContain("[image: image/png]");
    expect(await sentBody({})).not.toContain("image_url");
  });
});
