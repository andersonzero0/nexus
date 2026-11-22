import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "@nexus/contracts";
import { mapTranscriptToMastra } from "../../src/engine/mastra/map-transcript.js";

const assistant: TranscriptEntry = {
  role: "assistant",
  content: [{ type: "text", text: "checking" }, { type: "tool_call", id: "call_1", name: "calculator.evaluate", input: { expression: "1+1" } }, { type: "opaque", provider: "x", data: 1 }],
};
const results: TranscriptEntry = { role: "tool", content: [{ type: "tool_result", toolCallId: "call_1", content: [{ type: "text", text: "2" }] }, { type: "tool_result", toolCallId: "call_gone", content: [{ type: "text", text: "boom" }], isError: true }] };

describe("Mastra transcript mapping", () => {
  it("maps to AI SDK tool-call / tool-result parts with provider-safe names", () => {
    const out = mapTranscriptToMastra([{ role: "user", content: [{ type: "text", text: "go" }] }, assistant, results]);
    expect(out[1]).toEqual({ role: "assistant", content: [{ type: "text", text: "checking" }, { type: "tool-call", toolCallId: "call_1", toolName: "calculator__evaluate", input: { expression: "1+1" } }] });
    expect(out[2]).toEqual({
      role: "tool",
      content: [
        { type: "tool-result", toolCallId: "call_1", toolName: "calculator__evaluate", output: { type: "text", value: "2" } },
        { type: "tool-result", toolCallId: "call_gone", toolName: "unknown", output: { type: "error-text", value: "boom" } },
      ],
    });
  });
  it("keeps an injected user entry after the tool results", () => {
    const out = mapTranscriptToMastra([assistant, results, { role: "user", content: [{ type: "text", text: "also D" }] }]);
    expect(out.map((m) => m.role)).toEqual(["assistant", "tool", "user"]);
  });
  it("merges adjacent user entries and skips system and empty entries", () => {
    const out = mapTranscriptToMastra([{ role: "system", content: [{ type: "text", text: "s" }] }, { role: "user", content: [{ type: "text", text: "a" }] }, { role: "user", content: [{ type: "text", text: "b" }] }, { role: "assistant", content: [{ type: "opaque", provider: "x", data: 1 }] }]);
    expect(out).toEqual([{ role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }]);
  });
});
