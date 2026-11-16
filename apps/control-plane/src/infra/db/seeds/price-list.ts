/**
 * Bundled model price list (research R3), USD per million tokens. Used by the model-catalog service to seed
 * `model_catalog_entries.price_*` with `price_source = 'published'`; users can override (`price_source = 'user'`).
 * Local models are not listed: they default to $0 with `price_source = 'none'`.
 */
export interface BundledPrice {
  readonly provider: "anthropic";
  readonly modelId: string;
  readonly displayName: string;
  readonly inputPerMTok: number;
  readonly outputPerMTok: number;
  readonly cacheReadPerMTok: number | null;
}

export const MODEL_PRICE_LIST: readonly BundledPrice[] = [
  { provider: "anthropic", modelId: "claude-opus-5-5", displayName: "Claude Opus 5.5", inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: null },
  { provider: "anthropic", modelId: "claude-sonnet-5-5", displayName: "Claude Sonnet 5.5", inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: null },
  { provider: "anthropic", modelId: "claude-haiku-5-5", displayName: "Claude Haiku 5.5", inputPerMTok: 0.1, outputPerMTok: 0.5, cacheReadPerMTok: null },
];

export const findBundledPrice = (provider: string, modelId: string): BundledPrice | undefined =>
  MODEL_PRICE_LIST.find((p) => p.provider === provider && p.modelId === modelId);
