import { describe, expect, it } from "vitest";
import { HANDOFF_PROMPT, HANDOFF_TASK_TEXT } from "../../src/conversations/handoff-prompt.js";

describe("handoff prompt", () => {
  it("covers what the next conversation needs and forbids tools", () => {
    for (const part of ["What was done so far, and why", "decisions", "rejected", "Problems that are still open", "next steps", "machine, folder or resource", "plain text", "1,500 words", "Do not call tools"]) {
      expect(HANDOFF_PROMPT.toLowerCase()).toContain(part.toLowerCase());
    }
  });
  it("has the fixed task text", () => {
    expect(HANDOFF_TASK_TEXT).toBe("Write a handoff note for a new conversation");
  });
});
