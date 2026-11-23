import { createHash } from "node:crypto";

/** Spec 004, FR-055–FR-057 (R16, prompt-layers.md §7): a long text result is shown as head + marker + tail; the rest is read by ref. */

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";
const fmt = (n: number): string => n.toLocaleString("en-US");

/** `"o"` + 6 Crockford base32 chars of sha256(invocation id): stable, short enough for a small model to copy. */
export function outputRef(invocationId: string): string {
  const d = createHash("sha256").update(invocationId).digest();
  let acc = 0;
  for (let i = 0; i < 4; i++) acc = acc * 256 + (d[i] ?? 0);
  let out = "";
  for (let i = 0; i < 6; i++) out += CROCKFORD[Math.floor(acc / 2 ** (25 - 5 * i)) % 32] ?? "0";
  return `o${out}`;
}

export interface Excerpt {
  readonly excerpted: boolean;
  readonly text: string;
}

/** First `max` chars, cut back to the last whole line (at `max` when the slice has no newline). */
function headOf(text: string, max: number): string {
  const slice = text.slice(0, max);
  if (text.length > max && text[max] === "\n") return slice;
  const nl = slice.lastIndexOf("\n");
  return nl > 0 ? slice.slice(0, nl) : slice;
}

/** Last `max` chars, starting at a line start (at the limit when the slice has no newline). */
function tailOf(text: string, max: number): string {
  if (max <= 0) return "";
  const start = text.length - max;
  const slice = text.slice(start);
  if (start > 0 && text[start - 1] === "\n") return slice;
  const nl = slice.indexOf("\n");
  return nl >= 0 ? slice.slice(nl + 1) : slice;
}

/** Text within `budget` chars is returned unchanged; longer text keeps ⌊⅔⌋ of the budget as head and the rest as tail. */
export function excerpt(text: string, budget: number, ref: string): Excerpt {
  if (text.length <= budget) return { excerpted: false, text };
  const headBudget = Math.floor((budget * 2) / 3);
  const head = headOf(text, headBudget);
  const tail = tailOf(text, budget - headBudget);
  const cut = text.length - head.length - tail.length;
  const marker = `[… ${fmt(cut)} of ${fmt(text.length)} chars cut. Full output: ref "${ref}". Read more with output.read (a line range, or lines containing a word). …]`;
  return { excerpted: true, text: `${head}\n${marker}\n${tail}` };
}

/** A labelled range of lines, shortened to fit `maxChars` (never empty when the range exists). */
export function readRange(text: string, ref: string, startLine: number, lineCount: number, maxChars: number): string {
  const all = text.split("\n");
  if (startLine > all.length) return `Lines ${String(startLine)}–${String(startLine)} of ${String(all.length)} (output ${ref}): nothing there; the output has ${String(all.length)} lines.`;
  const picked: string[] = [];
  let used = 0;
  for (let i = startLine - 1; i < Math.min(all.length, startLine - 1 + lineCount); i++) {
    const line = all[i] ?? "";
    const room = maxChars - used;
    if (picked.length > 0 && line.length + 1 > room) break;
    picked.push(picked.length === 0 && line.length > room ? line.slice(0, Math.max(room, 0)) : line);
    used += line.length + 1;
  }
  return `Lines ${String(startLine)}–${String(startLine + picked.length - 1)} of ${String(all.length)} (output ${ref}):\n${picked.join("\n")}`;
}

/** Numbered lines that contain `word` (case-sensitive), as many as fit `maxChars`, and how many more there are. */
export function readFind(text: string, ref: string, word: string, maxChars: number): string {
  const rows: string[] = [];
  let matches = 0;
  let used = 0;
  let full = false;
  text.split("\n").forEach((line, i) => {
    if (!line.includes(word)) return;
    matches++;
    const row = `${String(i + 1)}: ${line}`;
    if (full || (rows.length > 0 && used + row.length + 1 > maxChars)) { full = true; return; }
    rows.push(row);
    used += row.length + 1;
  });
  const head = `Lines containing "${word}" in output ${ref} (${String(rows.length)} of ${String(matches)} matches):`;
  const more = matches > rows.length ? [`(${String(matches - rows.length)} more matches; use a narrower word or read a range.)`] : [];
  return [head, ...rows, ...more].join("\n");
}
