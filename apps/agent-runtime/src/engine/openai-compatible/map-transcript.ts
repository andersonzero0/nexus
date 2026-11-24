import type { TranscriptEntry } from "@nexus/contracts";
import { ToolNameMap } from "../port.js";

/** OpenAI chat message shapes the adapter sends (the subset NEXUS needs). */
export type OpenAIContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type OpenAIMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | OpenAIContentPart[] }
  | { role: "assistant"; content: string; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> }
  | { role: "tool"; tool_call_id: string; content: string };

export interface MapOptions {
  /** Add the images of tool results as an `image_url` part on a following user message (servers that accept images). */
  readonly supportsImages?: boolean;
  /** With `supportsImages`: only this many of the most recent images go as images; older ones stay as `[image: type]` text (default 3). */
  readonly maxImages?: number;
}

/** How many images the model is sent when the options say nothing (keeps screenshots from filling the window). */
export const DEFAULT_MAX_IMAGES = 3;

const textOf = (blocks: ReadonlyArray<{ type: string; text?: string }>): string =>
  blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");

/** Plain text when every part is text (the common case, accepted by every server), else the part list. */
function joinIfAllText(parts: OpenAIContentPart[]): string | OpenAIContentPart[] {
  const texts: string[] = [];
  for (const p of parts) {
    if (p.type !== "text") return parts;
    texts.push(p.text);
  }
  return texts.join("\n\n");
}

/**
 * Maps the provider-neutral transcript to OpenAI chat messages (research R16). Today's NEXUS blocks (`tool_call`, `tool_result`)
 * are not valid OpenAI content: Ollama rejects them with "invalid message format". The order is kept
 * (`assistant(tool_calls) → tool(results) → user(injected)`); `opaque` blocks are dropped; adjacent user entries are merged.
 */
export function mapTranscriptToOpenAI(messages: readonly TranscriptEntry[], options: MapOptions = {}): OpenAIMessage[] {
  const out: OpenAIMessage[] = [];
  // the images of tool results, oldest first: only the last `maxImages` of them are sent as images
  const totalImages = messages.reduce((n, m) => n + m.content.reduce((k, b) => k + (b.type === "tool_result" ? b.content.filter((c) => c.type === "image").length : 0), 0), 0);
  const firstSent = totalImages - Math.max(0, options.maxImages ?? DEFAULT_MAX_IMAGES);
  let imageIndex = 0;
  const pushUser = (parts: OpenAIContentPart[]): void => {
    const prev = out[out.length - 1];
    if (prev?.role === "user") {
      const prevParts: OpenAIContentPart[] = typeof prev.content === "string" ? [{ type: "text", text: prev.content }] : prev.content;
      const merged = [...prevParts, ...parts];
      prev.content = joinIfAllText(merged);
      return;
    }
    out.push({ role: "user", content: joinIfAllText(parts) });
  };

  for (const entry of messages) {
    if (entry.role === "system") continue;
    if (entry.role === "user") {
      const text = textOf(entry.content);
      if (text.length > 0) pushUser([{ type: "text", text }]);
      continue;
    }
    if (entry.role === "assistant") {
      const text = textOf(entry.content);
      const calls = entry.content.filter((b): b is Extract<typeof b, { type: "tool_call" }> => b.type === "tool_call");
      if (text.length === 0 && calls.length === 0) continue; // an opaque-only entry
      out.push({
        role: "assistant",
        content: text,
        ...(calls.length > 0
          ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: ToolNameMap.encode(c.name), arguments: JSON.stringify(c.input ?? {}) } })) }
          : {}),
      });
      continue;
    }
    // role === "tool": one `tool` message per result
    const images: OpenAIContentPart[] = [];
    for (const block of entry.content) {
      if (block.type !== "tool_result") continue;
      const parts: string[] = [];
      for (const c of block.content) {
        if (c.type === "text") parts.push(c.text);
        else {
          parts.push(`[image: ${c.mediaType}]`);
          if (options.supportsImages && imageIndex++ >= firstSent) images.push({ type: "image_url", image_url: { url: `data:${c.mediaType};base64,${c.dataBase64}` } });
        }
      }
      out.push({ role: "tool", tool_call_id: block.toolCallId, content: parts.join("\n") });
    }
    if (images.length > 0) pushUser([{ type: "text", text: "Images returned by the tool call(s) above:" }, ...images]);
  }
  return out;
}
