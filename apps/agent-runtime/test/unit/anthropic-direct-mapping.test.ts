import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "@nexus/contracts";
import { mapTranscriptToAnthropic } from "../../src/engine/anthropic-direct/map-transcript.js";
import { isContextWindowError, providerErrorMessage } from "../../src/engine/port.js";

const assistant: TranscriptEntry = {
  role: "assistant",
  content: [{ type: "text", text: "checking" }, { type: "tool_call", id: "toolu_1", name: "clock.now", input: { timezone: "UTC" } }, { type: "opaque", provider: "anthropic", data: { signature: "x" } }],
};
const results: TranscriptEntry = { role: "tool", content: [{ type: "tool_result", toolCallId: "toolu_1", content: [{ type: "text", text: "12:00" }], isError: true }] };

describe("Anthropic-direct image cap", () => {
  it("keeps only the 3 most recent images as image blocks; older ones become [image: type] text", () => {
    const step = (n: number): TranscriptEntry[] => [
      { role: "assistant", content: [{ type: "tool_call", id: `toolu_${String(n)}`, name: "browser.screenshot", input: {} }] },
      { role: "tool", content: [{ type: "tool_result", toolCallId: `toolu_${String(n)}`, content: [{ type: "image", mediaType: "image/png", dataBase64: `IMG${String(n)}` }] }] },
    ];
    const out = JSON.stringify(mapTranscriptToAnthropic([{ role: "user", content: [{ type: "text", text: "go" }] }, ...[1, 2, 3, 4, 5].flatMap(step)]));
    for (const n of [1, 2]) { expect(out).not.toContain(`"data":"IMG${String(n)}"`); }
    for (const n of [3, 4, 5]) { expect(out).toContain(`"data":"IMG${String(n)}"`); }
    expect(out.match(/\[image: image\/png\]/g)).toHaveLength(2);
  });
});

describe("Anthropic-direct transcript mapping", () => {
  it("maps tool_call to tool_use (encoded name) and tool_result to a user tool_result block", () => {
    const out = mapTranscriptToAnthropic([{ role: "user", content: [{ type: "text", text: "go" }] }, assistant, results]);
    expect(out).toEqual([
      { role: "user", content: [{ type: "text", text: "go" }] },
      { role: "assistant", content: [{ type: "text", text: "checking" }, { type: "tool_use", id: "toolu_1", name: "clock__now", input: { timezone: "UTC" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "12:00" }], is_error: true }] },
    ]);
  });
  it("puts an owner message injected after tool results in the same user turn, after the results", () => {
    const out = mapTranscriptToAnthropic([assistant, results, { role: "user", content: [{ type: "text", text: "also D" }] }]);
    expect(out).toHaveLength(2);
    const last = out[1];
    expect(last?.role).toBe("user");
    expect(last?.content.map((b) => b.type)).toEqual(["tool_result", "text"]);
  });
  it("maps image results to base64 image blocks and drops opaque blocks", () => {
    const img: TranscriptEntry = { role: "tool", content: [{ type: "tool_result", toolCallId: "toolu_1", content: [{ type: "image", mediaType: "image/webp", dataBase64: "QUJD" }] }] };
    const out = mapTranscriptToAnthropic([assistant, img]);
    expect(JSON.stringify(out)).toContain('"media_type":"image/webp"');
    expect(JSON.stringify(out)).not.toContain("opaque");
  });
});

describe("context window error detection", () => {
  it("recognises provider 'too long' rejections and nothing else", () => {
    expect(isContextWindowError(400, "prompt is too long: 250000 tokens > 200000 maximum")).toBe(true);
    expect(isContextWindowError(400, "input length and max_tokens exceed context limit")).toBe(false);
    expect(isContextWindowError(400, "This model's maximum context length is 8192 tokens")).toBe(true);
    expect(isContextWindowError(500, "context length exceeded")).toBe(false);
    expect(isContextWindowError(400, "invalid message format")).toBe(false);
    expect(isContextWindowError(undefined, "request exceeds the available context size")).toBe(true);
  });
  it("extracts the provider message", () => {
    expect(providerErrorMessage('{"error":{"message":"boom"}}', "f")).toBe("boom");
    expect(providerErrorMessage('{"error":"boom"}', "f")).toBe("boom");
    expect(providerErrorMessage("", "fallback")).toBe("fallback");
    expect(providerErrorMessage("plain", "f")).toBe("plain");
  });
});
