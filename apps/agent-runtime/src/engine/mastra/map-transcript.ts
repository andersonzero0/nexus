import type { TranscriptEntry } from "@nexus/contracts";
import { ToolNameMap } from "../port.js";

/** The subset of the AI SDK `ModelMessage` shapes Mastra's `agent.generate` takes. */
export type MastraMessage =
  | { role: "user"; content: Array<{ type: "text"; text: string }> }
  | { role: "assistant"; content: Array<{ type: "text"; text: string } | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }> }
  | {
      role: "tool";
      content: Array<{
        type: "tool-result";
        toolCallId: string;
        toolName: string;
        output: { type: "text" | "error-text"; value: string };
      }>;
    };

/**
 * Maps the neutral transcript to AI SDK model messages (`tool-call` / `tool-result` parts, names encoded provider-safe).
 * `opaque` blocks are dropped. Image results become a text placeholder (the SDK's `content` output is provider-dependent).
 */
export function mapTranscriptToMastra(messages: readonly TranscriptEntry[]): MastraMessage[] {
  const out: MastraMessage[] = [];
  const nameOf = new Map<string, string>();
  for (const entry of messages) {
    if (entry.role === "system") continue;
    if (entry.role === "user") {
      const text = entry.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      if (text.length === 0) continue;
      const prev = out[out.length - 1];
      if (prev?.role === "user") prev.content.push({ type: "text", text });
      else out.push({ role: "user", content: [{ type: "text", text }] });
    } else if (entry.role === "assistant") {
      const content: Extract<MastraMessage, { role: "assistant" }>["content"] = [];
      for (const b of entry.content) {
        if (b.type === "text" && b.text.length > 0) content.push({ type: "text", text: b.text });
        else if (b.type === "tool_call") {
          const toolName = ToolNameMap.encode(b.name);
          nameOf.set(b.id, toolName);
          content.push({ type: "tool-call", toolCallId: b.id, toolName, input: b.input ?? {} });
        }
      }
      if (content.length > 0) out.push({ role: "assistant", content });
    } else {
      const content: Extract<MastraMessage, { role: "tool" }>["content"] = [];
      for (const b of entry.content) {
        if (b.type !== "tool_result") continue;
        const value = b.content.map((c) => (c.type === "text" ? c.text : `[image: ${c.mediaType}]`)).join("\n");
        content.push({ type: "tool-result", toolCallId: b.toolCallId, toolName: nameOf.get(b.toolCallId) ?? "unknown", output: { type: b.isError ? "error-text" : "text", value } });
      }
      if (content.length > 0) out.push({ role: "tool", content });
    }
  }
  return out;
}
