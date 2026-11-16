import type { PriceSource, Usage } from "@nexus/contracts";

export interface ModelPrice {
  readonly inputPerMTok: number | null;
  readonly outputPerMTok: number | null;
  readonly cacheReadPerMTok: number | null;
  readonly source: PriceSource;
}

/**
 * Estimated cost in USD, rounded to micro-dollars. `null` = unknown (no price): callers show "—" and do not count
 * it toward a spend limit. Cache-read tokens fall back to the input price when no cache-read price exists.
 * `inputTokens` excludes cache-read tokens (provider convention for cached prompts).
 */
export function estimateCostUsd(usage: Pick<Usage, "inputTokens" | "outputTokens" | "cacheReadTokens">, price: ModelPrice): number | null {
  if (price.source === "none" || price.inputPerMTok === null || price.outputPerMTok === null) return null;
  const cacheRate = price.cacheReadPerMTok ?? price.inputPerMTok;
  const usd =
    (usage.inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok + (usage.cacheReadTokens ?? 0) * cacheRate) / 1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}
