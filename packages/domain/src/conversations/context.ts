import type { ContextMeter, ContextWindowSource } from "@nexus/contracts";
import { DEFAULT_TOKENS_PER_CHAR, HANDOFF_SUGGEST_SHARE, PROMPT_GUARD_SHARE } from "./constants.js";

/** Provider-reported usage of a reply step → tokens the conversation occupies (R9). */
export const contextTokensOf = (usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number | undefined }): number =>
  usage.inputTokens + (usage.cacheReadTokens ?? 0) + usage.outputTokens;

/**
 * Tokens a send may use: `floor(0.90 × window)` for a probed or assumed window (the rest is kept for the reply), the whole window
 * when the provider itself reported it, `null` when unknown.
 */
export function limitTokens(windowTokens: number | null, source: ContextWindowSource | null): number | null {
  if (windowTokens === null || windowTokens <= 0) return null;
  if (source === "runtime_probe" || source === "assumed_default") return Math.max(1, Math.floor(PROMPT_GUARD_SHARE * windowTokens));
  return windowTokens;
}

export interface MeterInput {
  readonly usedTokens: number;
  readonly windowTokens: number | null;
  readonly windowSource: ContextWindowSource | null;
  readonly costUsd: number;
  readonly costPartial: boolean;
  readonly measuredModelId: string | null;
}

export function computeMeter(input: MeterInput): ContextMeter {
  const windowTokens = input.windowTokens !== null && input.windowTokens > 0 ? input.windowTokens : null;
  const share = windowTokens === null ? null : input.usedTokens / windowTokens;
  return {
    usedTokens: input.usedTokens,
    windowTokens,
    windowSource: windowTokens === null ? null : input.windowSource,
    limitTokens: limitTokens(windowTokens, input.windowSource),
    share,
    suggestHandoff: share !== null && share >= HANDOFF_SUGGEST_SHARE,
    costUsd: input.costUsd,
    costPartial: input.costPartial,
    measuredModelId: input.measuredModelId,
  };
}

/** Rough size of an owner message in tokens: `ceil(chars / 4) + 8` (framing). */
export const estimateMessageTokens = (text: string): number => Math.ceil(text.length / 4) + 8;

/** FR-028: refuse a send (or hand-over) that would not fit. Unknown window → never refuse here (the provider decides). */
export function shouldRefuse(meter: Pick<ContextMeter, "usedTokens" | "limitTokens">, estimateTokens: number): boolean {
  return meter.limitTokens !== null && meter.usedTokens + estimateTokens >= meter.limitTokens;
}

export interface TurnCost {
  readonly costUsd: number | null;
}

/** Sum of turn costs; `costPartial` when any turn's price is unknown. */
export function sumCost(turns: readonly TurnCost[]): { costUsd: number; costPartial: boolean } {
  let total = 0;
  let partial = false;
  for (const t of turns) {
    if (t.costUsd === null) partial = true;
    else total += t.costUsd;
  }
  return { costUsd: Math.round(total * 1e6) / 1e6, costPartial: partial };
}

/** Runtime estimate of a model request: `ceil(chars × tokensPerChar)`, `1/3` without calibration (R9). */
export const estimatePromptTokens = (chars: number, tokensPerChar?: number | null): number =>
  Math.ceil(chars * (tokensPerChar !== null && tokensPerChar !== undefined && tokensPerChar > 0 ? tokensPerChar : DEFAULT_TOKENS_PER_CHAR));

export interface PromptGuardInput {
  readonly promptChars: number;
  readonly tokensPerChar?: number | null;
  readonly windowTokens: number | null;
  readonly windowSource: ContextWindowSource | null;
}

/**
 * The runtime does not send a request that would not fit a window the platform only probed or assumed (Ollama truncates silently).
 * Never blocks for a provider-reported window (the provider rejects) or an unknown one.
 */
export function promptGuard(input: PromptGuardInput): { blocked: boolean; estimateTokens: number; limitTokens: number | null } {
  const estimateTokens = estimatePromptTokens(input.promptChars, input.tokensPerChar);
  const guarded = input.windowSource === "runtime_probe" || input.windowSource === "assumed_default";
  const limit = guarded ? limitTokens(input.windowTokens, input.windowSource) : null;
  return { blocked: limit !== null && estimateTokens >= limit, estimateTokens, limitTokens: limit };
}
