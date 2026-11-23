import { describe, expect, it } from "vitest";
import { nextOwnerMessage, teachBody, teachDraft } from "../../src/features/teach/model/teach-draft";

describe("teach draft", () => {
  it("pre-fills with the owner's next message after the reply, else empty; the type defaults to lesson", () => {
    expect(teachDraft("  no, use the staging folder ")).toEqual({ content: "no, use the staging folder", type: "lesson" });
    expect(teachDraft(null)).toEqual({ content: "", type: "lesson" });
    expect(teachDraft(undefined)).toEqual({ content: "", type: "lesson" });
  });

  it("finds the owner message that follows an agent reply, skipping tools and notes, and stops at the next reply", () => {
    const log = [
      { kind: "user", text: "move the file" },
      { kind: "agent", text: "moved it to Docs" },
      { kind: "tool" },
      { kind: "note" },
      { kind: "user", text: "no, use the staging folder" },
      { kind: "agent", text: "ok" },
    ];
    expect(nextOwnerMessage(log, 1)).toBe("no, use the staging folder");
    expect(nextOwnerMessage(log, 5)).toBeNull();
    expect(nextOwnerMessage([{ kind: "agent", text: "a" }, { kind: "agent", text: "b" }, { kind: "user", text: "late" }], 0)).toBeNull();
  });

  it("builds the request with the link to the run or the conversation", () => {
    expect(teachBody({ content: " lesson ", type: "lesson" }, { conversationId: "c1", executionId: "e1" })).toEqual({ content: "lesson", type: "lesson", conversationId: "c1", executionId: "e1" });
    expect(teachBody({ content: "x", type: "preference" }, {})).toEqual({ content: "x", type: "preference" });
  });
});
