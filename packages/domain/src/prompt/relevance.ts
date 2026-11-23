import type { MemoryType } from "@nexus/contracts";

/** Research R8: a tiny, dependency-free BM25 over the agent's own notes (no embeddings, no model call). */
const STOPWORDS = new Set([
  // en
  "the", "an", "and", "or", "of", "to", "in", "on", "at", "for", "with", "is", "are", "was", "were", "be", "been", "it", "its", "this", "that", "these", "those", "as", "by", "from", "do", "does", "did", "not", "no", "if", "then", "so", "but", "you", "your", "me", "my", "we", "our", "they", "them", "their", "can", "will", "would", "should", "could", "has", "have", "had", "please",
  // pt
  "de", "da", "do", "das", "dos", "em", "no", "na", "nos", "nas", "um", "uma", "uns", "umas", "e", "ou", "que", "com", "para", "por", "se", "ao", "aos", "como", "mais", "nao", "foi", "ser", "sao", "eh", "esta", "este", "isso", "isto", "voce", "meu", "minha", "seu", "sua", "tem", "ter", "vai", "ha",
]);

const K1 = 1.2;
const B = 0.75;

/** NFKD, diacritics stripped, lowercase, split on non-alphanumerics. Stopwords and one-letter tokens go; the rest is stemmed. */
export function tokenize(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t))
    .map(stem);
}

/** Light stemming: `-ing`, `-ed`, `-es`, `-s`, `-cao/-coes` (ção/ções after diacritics are stripped), `-mente`. Never below 3 letters. */
export function stem(token: string): string {
  const rules: ReadonlyArray<readonly [RegExp, string]> = [
    [/mente$/, ""], [/coes$/, "c"], [/cao$/, "c"], [/ing$/, ""], [/ed$/, ""], [/es$/, ""], [/s$/, ""],
  ];
  for (const [re, rep] of rules) {
    if (re.test(token)) {
      const out = token.replace(re, rep);
      if (out.length >= 3) return out;
    }
  }
  return token;
}

export interface RankCandidate {
  readonly id: string;
  readonly ref: number;
  readonly type: MemoryType;
  readonly text: string;
  /** Epoch ms of the last confirmation (set on create, update, owner edit, approve). */
  readonly lastConfirmedAt: number;
}

export interface Ranked<T extends RankCandidate> {
  readonly item: T;
  readonly score: number;
}

const TYPE_RANK: Record<MemoryType, number> = { preference: 0, lesson: 1, fact: 2 };

/** Order: score desc, type (preference > lesson > fact), last confirmed desc, ref asc. Total and deterministic. */
function compare<T extends RankCandidate>(a: Ranked<T>, b: Ranked<T>): number {
  return b.score - a.score || TYPE_RANK[a.item.type] - TYPE_RANK[b.item.type] || b.item.lastConfirmedAt - a.item.lastConfirmedAt || a.item.ref - b.item.ref;
}

/** BM25 (k1 = 1.2, b = 0.75) of `query` over the candidates' texts; ties broken as `compare`. A query with no usable word scores 0 for all. */
export function rank<T extends RankCandidate>(query: string, candidates: readonly T[]): Ranked<T>[] {
  const terms = [...new Set(tokenize(query))];
  const docs = candidates.map((c) => tokenize(c.text));
  const n = docs.length;
  const avgLen = n === 0 ? 0 : docs.reduce((s, d) => s + d.length, 0) / n || 1;
  const df = new Map<string, number>();
  for (const t of terms) df.set(t, docs.reduce((s, d) => s + (d.includes(t) ? 1 : 0), 0));
  const ranked = candidates.map((item, i): Ranked<T> => {
    const doc = docs[i] ?? [];
    let score = 0;
    for (const t of terms) {
      const f = doc.reduce((s, x) => s + (x === t ? 1 : 0), 0);
      if (f === 0) continue;
      const d = df.get(t) ?? 0;
      const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * doc.length) / avgLen)));
    }
    return { item, score };
  });
  return ranked.sort(compare);
}
