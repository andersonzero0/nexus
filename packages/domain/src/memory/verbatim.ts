import { VERBATIM_MIN_CHARS } from "../prompt/constants.js";

const normalize = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Does `text` copy a passage of at least `minChars` consecutive characters (whitespace collapsed, case ignored) from `corpus`?
 * The corpus is the model-visible output of untrusted tools: a note that repeats it is quarantined (FR-038, SC-009).
 * Linear: a rolling hash over the corpus is looked up in the hashes of the text's own windows, and a hit is verified.
 */
export function sharesVerbatimPassage(text: string, corpus: string, minChars: number = VERBATIM_MIN_CHARS): boolean {
  const t = normalize(text);
  const c = normalize(corpus);
  if (t.length < minChars || c.length < minChars) return false;
  const BASE = 257;
  let top = 1; // BASE^(minChars-1) mod 2^32
  for (let i = 1; i < minChars; i++) top = Math.imul(top, BASE);
  const windows = new Map<number, number[]>();
  let h = 0;
  for (let i = 0; i < t.length; i++) {
    h = (Math.imul(h, BASE) + t.charCodeAt(i)) | 0;
    if (i >= minChars) h = (h - Math.imul(t.charCodeAt(i - minChars), Math.imul(top, BASE))) | 0;
    if (i >= minChars - 1) {
      const start = i - minChars + 1;
      const list = windows.get(h);
      if (list) list.push(start);
      else windows.set(h, [start]);
    }
  }
  h = 0;
  for (let i = 0; i < c.length; i++) {
    h = (Math.imul(h, BASE) + c.charCodeAt(i)) | 0;
    if (i >= minChars) h = (h - Math.imul(c.charCodeAt(i - minChars), Math.imul(top, BASE))) | 0;
    if (i >= minChars - 1) {
      const hits = windows.get(h);
      if (!hits) continue;
      const start = i - minChars + 1;
      const passage = c.slice(start, start + minChars);
      if (hits.some((s) => t.startsWith(passage, s))) return true;
    }
  }
  return false;
}
