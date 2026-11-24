import type { TranscriptEntry } from "@nexus/contracts";
import { firstSentImageIndex } from "../images.js";
import { ToolNameMap } from "../port.js";

type AnthropicBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; content: Array<{ type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } }>; is_error?: boolean };
export interface AnthropicMessage {
  role: "user" | "assistant";
  content: AnthropicBlock[];
}

/**
 * Maps the neutral transcript to Anthropic messages: `tool_call` → `tool_use`, `tool_result` → `tool_result` inside a user message,
 * `opaque` blocks dropped (they are provider-specific and replayed only by their own provider), adjacent user entries merged so
 * an owner message injected after tool results stays in the same user turn (R16). Only the 3 most recent images go as image blocks;
 * older ones stay as `[image: type]` text so a long run does not re-send every screenshot at every step.
 */
export function mapTranscriptToAnthropic(messages: readonly TranscriptEntry[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  const firstSent = firstSentImageIndex(messages);
  let imageIndex = 0;
  const push = (role: "user" | "assistant", content: AnthropicBlock[]): void => {
    if (content.length === 0) return;
    const prev = out[out.length - 1];
    if (prev?.role === role) prev.content.push(...content);
    else out.push({ role, content });
  };
  for (const entry of messages) {
    if (entry.role === "system") continue;
    const blocks: AnthropicBlock[] = [];
    for (const b of entry.content) {
      if (b.type === "text") {
        if (b.text.length > 0) blocks.push({ type: "text", text: b.text });
      } else if (b.type === "tool_call") {
        blocks.push({ type: "tool_use", id: b.id, name: ToolNameMap.encode(b.name), input: b.input ?? {} });
      } else if (b.type === "tool_result") {
        blocks.push({
          type: "tool_result",
          tool_use_id: b.toolCallId,
          content: b.content.map((c) => (c.type === "text" ? { type: "text" as const, text: c.text } : imageIndex++ >= firstSent ? { type: "image" as const, source: { type: "base64" as const, media_type: c.mediaType, data: c.dataBase64 } } : { type: "text" as const, text: `[image: ${c.mediaType}]` })),
          ...(b.isError ? { is_error: true } : {}),
        });
      }
    }
    // tool results ride in a user message; Anthropic wants them first in that message
    if (entry.role === "assistant") push("assistant", blocks);
    else if (entry.role === "tool") push("user", blocks);
    else push("user", blocks);
  }
  return out;
}
