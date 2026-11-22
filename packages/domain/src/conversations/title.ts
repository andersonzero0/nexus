import { AUTO_TITLE_CHARS, TITLE_MAX } from "./constants.js";

/** Auto title (FR-002): first 60 chars of the first message, whitespace collapsed, `…` if cut. Always 1–120 chars. */
export function autoTitle(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return "Conversation";
  const chars = Array.from(collapsed);
  if (chars.length <= AUTO_TITLE_CHARS) return collapsed.slice(0, TITLE_MAX);
  return `${chars.slice(0, AUTO_TITLE_CHARS).join("").trimEnd()}…`;
}
