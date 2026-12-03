import type { TranscriptEntry } from "@nexus/contracts";

/** How many images a model is sent when nothing says otherwise: screenshots would fill the window if every step re-sent all of them. */
export const DEFAULT_MAX_IMAGES = 3;

/**
 * How many images a model gets, by the size of its context window. A local model on a 4,096-token window (Ollama's default) cannot hold three
 * screenshots plus the system prompt and the tool manifest: the provider rejects the request and the run dies with CONTEXT_WINDOW_EXCEEDED.
 * Only the latest picture matters to act on the screen, so small windows keep one.
 */
export function imageBudget(contextWindow: number | null | undefined): number {
  if (!contextWindow || contextWindow <= 0) return DEFAULT_MAX_IMAGES;
  if (contextWindow <= 8_192) return 1;
  if (contextWindow <= 16_384) return 2;
  return DEFAULT_MAX_IMAGES;
}

/**
 * Which images of the tool results (oldest first) are sent as images: returns the index of the first one that is. Everything
 * before it stays as `[image: type]` text. Counts every tool result of every entry.
 */
export function firstSentImageIndex(messages: readonly TranscriptEntry[], maxImages: number = DEFAULT_MAX_IMAGES): number {
  const total = messages.reduce((n, m) => n + m.content.reduce((k, b) => k + (b.type === "tool_result" ? b.content.filter((c) => c.type === "image").length : 0), 0), 0);
  return total - Math.max(0, maxImages);
}

/**
 * What one image costs the window, in the characters the guard counts. The base64 of a screenshot is ~100 KB of text but only a
 * few hundred to ~1.5k tokens to the model; counting the base64 made a conversation with one screenshot look like it overflowed.
 */
export const IMAGE_PROMPT_CHARS = 4_000;

/**
 * Size of the transcript as the next request will carry it: images are not their base64. An image that is sent (vision model, one of the
 * most recent `maxImages`) costs `IMAGE_PROMPT_CHARS`; the others are the short `[image: type]` placeholder text.
 */
export function transcriptChars(messages: readonly TranscriptEntry[], o: { native: boolean; maxImages?: number }): number {
  const first = firstSentImageIndex(messages, o.maxImages);
  let seen = 0;
  let extra = 0;
  const stripped = messages.map((m) => ({
    ...m,
    content: m.content.map((b) => {
      if (b.type !== "tool_result") return b;
      return {
        ...b,
        content: b.content.map((c) => {
          if (c.type !== "image") return c;
          if (o.native && seen >= first) extra += IMAGE_PROMPT_CHARS;
          seen += 1;
          return { type: "image" as const, mediaType: c.mediaType };
        }),
      };
    }),
  }));
  return JSON.stringify(stripped).length + extra;
}
