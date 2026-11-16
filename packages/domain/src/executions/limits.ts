import type { Limits, LimitKind } from "@nexus/contracts";

export interface LimitInput {
  readonly limits: Limits;
  readonly stepsCompleted: number;
  readonly startedAt: Date;
  readonly now: Date;
  /** Estimated spend so far (unknown prices count as 0). */
  readonly spendUsd: number;
}

export interface LimitHit {
  readonly limit: LimitKind;
  readonly value: number;
}

const elapsedS = (i: LimitInput): number => Math.max(0, (i.now.getTime() - i.startedAt.getTime()) / 1000);

/** First exceeded limit in the order steps → duration → spend (FR-021), or `null`. Checked before each model call. */
export function evaluateLimits(i: LimitInput): LimitHit | null {
  if (i.stepsCompleted >= i.limits.maxSteps) return { limit: "max_steps", value: i.limits.maxSteps };
  if (elapsedS(i) >= i.limits.maxDurationS) return { limit: "max_duration", value: i.limits.maxDurationS };
  if (i.limits.maxSpendUsd !== null && i.spendUsd >= i.limits.maxSpendUsd) return { limit: "max_spend", value: i.limits.maxSpendUsd };
  return null;
}

export interface RemainingLimits {
  readonly stepsLeft: number;
  readonly secondsLeft: number;
  readonly spendLeftUsd: number | null;
}

/** What the heartbeat reports back to the runtime. */
export function remainingLimits(i: LimitInput): RemainingLimits {
  return {
    stepsLeft: Math.max(0, i.limits.maxSteps - i.stepsCompleted),
    secondsLeft: Math.max(0, Math.round(i.limits.maxDurationS - elapsedS(i))),
    spendLeftUsd: i.limits.maxSpendUsd === null ? null : Math.max(0, Math.round((i.limits.maxSpendUsd - i.spendUsd) * 1e6) / 1e6),
  };
}
