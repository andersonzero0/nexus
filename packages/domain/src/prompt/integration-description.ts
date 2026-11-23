import { SERVER_LINE_MAX } from "./constants.js";

/** Server instructions stored at most this long (data-model: `integrations.server_instructions` ≤ 4,000). */
export const SERVER_INSTRUCTIONS_MAX = 4000;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** What a server says about itself is untrusted: control characters out, whitespace collapsed, bounded. */
export function sanitizeServerText(raw: string, max: number = SERVER_INSTRUCTIONS_MAX): string {
  return raw.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Markdown, links, code and URLs out; the plain words stay (prompt-layers.md §10 step 2). */
function stripMarkup(s: string): string {
  return s
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/[*_~>#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function firstSentence(s: string): string {
  const m = /^(.*?[.!?])(?:\s|$)/.exec(s);
  return (m?.[1] ?? s).trim();
}

function cutAtWord(s: string, max: number): string {
  if (s.length <= max) return s;
  const slice = s.slice(0, max);
  const lastSpace = slice.lastIndexOf(" ");
  const base = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
  return `${base.replace(/[\s.,;:!?-]+$/, "")}…`;
}

/**
 * One line (≤ 160 chars) describing an integration, derived WITHOUT a model (FR-025, R6): from the server instructions, else the
 * first non-empty tool description. Pure and bounded for any input. `null` when nothing usable is left (the generic line is used).
 */
export function deriveIntegrationLine(instructions: string | null | undefined, toolDescriptions: readonly string[]): string | null {
  const candidates = [instructions ?? "", ...toolDescriptions.slice(0, 20)];
  for (const raw of candidates) {
    if (raw.trim() === "") continue;
    const text = stripMarkup(sanitizeServerText(raw, 20_000));
    if (text === "") continue;
    const line = cutAtWord(firstSentence(text), SERVER_LINE_MAX);
    if (line !== "") return line;
  }
  return null;
}
