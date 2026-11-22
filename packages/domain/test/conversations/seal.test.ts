import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "@nexus/contracts";
import { sealTranscript } from "../../src/conversations/seal.js";

const assistant = (...ids: string[]): TranscriptEntry => ({
  role: "assistant",
  content: [{ type: "text", text: "working" }, ...ids.map((id) => ({ type: "tool_call" as const, id, name: "clock.now", input: {} }))],
});
const text = (e: TranscriptEntry | null, i: number): string => {
  const b = e?.content[i];
  if (b?.type !== "tool_result") throw new Error("not a result");
  const c = b.content[0];
  return c?.type === "text" ? c.text : "";
};

describe("sealTranscript", () => {
  it("is a no-op when every call has a result or there are no calls", () => {
    expect(sealTranscript({ role: "tool", content: [] }, [])).toBeNull();
    expect(sealTranscript({ role: "assistant", content: [{ type: "text", text: "done" }] }, [])).toBeNull();
    expect(sealTranscript({ role: "user", content: [{ type: "text", text: "hi" }] }, [])).toBeNull();
    expect(sealTranscript(undefined, [])).toBeNull();
  });
  it("adds one synthetic result per unanswered call from the invocation's final status", () => {
    const sealed = sealTranscript(assistant("a", "b", "c", "d", "e"), [
      { toolCallId: "a", status: "cancelled" },
      { toolCallId: "b", status: "outcome_unknown" },
      { toolCallId: "c", status: "denied" },
      { toolCallId: "d", status: "requested" },
      // "e" has no invocation row at all
    ]);
    expect(sealed?.role).toBe("tool");
    expect(sealed?.content).toHaveLength(5);
    expect(text(sealed, 0)).toBe("CANCELLED");
    expect(text(sealed, 1)).toBe("OUTCOME_UNKNOWN: the platform stopped while this ran; it was not run again");
    expect(text(sealed, 2)).toMatch(/^DENIED: /);
    expect(text(sealed, 3)).toMatch(/^NOT_RUN: /);
    expect(text(sealed, 4)).toMatch(/^NOT_RUN: /);
    const ids = sealed?.content.map((b) => (b.type === "tool_result" ? b.toolCallId : "")) ;
    expect(ids).toEqual(["a", "b", "c", "d", "e"]);
    expect(sealed?.content.every((b) => b.type === "tool_result" && b.isError === true)).toBe(true);
  });
  it("never claims a call that may have run was not run", () => {
    const sealed = sealTranscript(assistant("a", "b"), [{ toolCallId: "a", status: "executing" }, { toolCallId: "b", status: "succeeded" }]);
    expect(text(sealed, 0)).toMatch(/^OUTCOME_UNKNOWN/);
    expect(text(sealed, 1)).toMatch(/^OUTCOME_UNKNOWN/);
  });
});
