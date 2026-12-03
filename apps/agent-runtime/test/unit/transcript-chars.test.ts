import type { TranscriptEntry } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { IMAGE_PROMPT_CHARS, transcriptChars } from "../../src/engine/images.js";

const shot = (n: number): TranscriptEntry => ({ role: "tool", content: [{ type: "tool_result", toolCallId: `c${String(n)}`, content: [{ type: "image", mediaType: "image/webp", dataBase64: "A".repeat(100_000) }] }] });
const text: TranscriptEntry = { role: "user", content: [{ type: "text", text: "hello" }] };

describe("transcriptChars", () => {
  it("does not count the base64 of a screenshot (one screenshot used to look like 100 KB of prompt)", () => {
    const withShot = transcriptChars([text, shot(1)], { native: true });
    expect(withShot).toBeLessThan(IMAGE_PROMPT_CHARS + 500);
    expect(withShot).toBeGreaterThan(IMAGE_PROMPT_CHARS);
  });

  it("charges only the most recent 3 images when the model sees images; older ones are placeholders", () => {
    const five = [shot(1), shot(2), shot(3), shot(4), shot(5)];
    const native = transcriptChars(five, { native: true });
    const blind = transcriptChars(five, { native: false });
    expect(native - blind).toBe(3 * IMAGE_PROMPT_CHARS);
  });

  it("a model without vision pays nothing for images", () => {
    expect(transcriptChars([shot(1)], { native: false })).toBeLessThan(400);
  });

  it("is the plain JSON size when there is no image", () => {
    expect(transcriptChars([text], { native: true })).toBe(JSON.stringify([text]).length);
  });
});
