import type { TranscriptEntry } from "@nexus/contracts";

/** How many images a model is sent when nothing says otherwise: screenshots would fill the window if every step re-sent all of them. */
export const DEFAULT_MAX_IMAGES = 3;

/**
 * Which images of the tool results (oldest first) are sent as images: returns the index of the first one that is. Everything
 * before it stays as `[image: type]` text. Counts every tool result of every entry.
 */
export function firstSentImageIndex(messages: readonly TranscriptEntry[], maxImages: number = DEFAULT_MAX_IMAGES): number {
  const total = messages.reduce((n, m) => n + m.content.reduce((k, b) => k + (b.type === "tool_result" ? b.content.filter((c) => c.type === "image").length : 0), 0), 0);
  return total - Math.max(0, maxImages);
}
