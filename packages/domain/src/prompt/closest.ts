import { RECOVERY_NAMES_MAX } from "./constants.js";

const tokens = (key: string): string[] => key.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 0);

/** Edit distance between two short strings (tool keys). Iterative, O(n·m). */
export function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    for (let j = 1; j <= b.length; j++) cur.push(Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = cur;
  }
  return prev[b.length] ?? 0;
}

/**
 * The offered tools that look most like the name the model used (FR-047): most shared tokens first, then the smallest edit distance, then
 * the key itself, at most 3. Chosen only from `offered`, so an error can never reveal a tool the agent was not given. Pure.
 */
export function closestTools(given: string, offered: readonly string[], max = 3): string[] {
  const want = new Set(tokens(given));
  return [...new Set(offered)]
    .map((key) => ({ key, shared: tokens(key).filter((t) => want.has(t)).length, dist: levenshtein(given.toLowerCase(), key.toLowerCase()) }))
    .sort((a, b) => b.shared - a.shared || a.dist - b.dist || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, max)
    .map((c) => c.key);
}

/** A sorted, bounded list of names for a recovery error (`"a", "b"`), only names the caller may know. */
export function quotedNames(names: readonly string[], max: number = RECOVERY_NAMES_MAX): string {
  return [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).slice(0, max).map((n) => `"${n}"`).join(", ");
}
