import { describe, expect, it } from "vitest";
import { evaluateLimits, remainingLimits } from "../../src/executions/limits.js";

const limits = { maxSteps: 3, maxDurationS: 60, maxSpendUsd: 1 as number | null };
const t0 = new Date("2026-01-01T00:00:00Z");
const at = (s: number) => new Date(t0.getTime() + s * 1000);

describe("evaluateLimits", () => {
  it("reports nothing while within every limit", () => {
    expect(evaluateLimits({ limits, stepsCompleted: 2, startedAt: t0, now: at(30), spendUsd: 0.5 })).toBeNull();
  });

  it("reports max_steps when the step budget is used up", () => {
    expect(evaluateLimits({ limits, stepsCompleted: 3, startedAt: t0, now: at(1), spendUsd: 0 })).toEqual({ limit: "max_steps", value: 3 });
  });

  it("reports max_duration when elapsed >= limit", () => {
    expect(evaluateLimits({ limits, stepsCompleted: 0, startedAt: t0, now: at(60), spendUsd: 0 })).toEqual({ limit: "max_duration", value: 60 });
    expect(evaluateLimits({ limits, stepsCompleted: 0, startedAt: t0, now: at(59), spendUsd: 0 })).toBeNull();
  });

  it("reports max_spend when spend >= limit and ignores spend when no ceiling is set", () => {
    expect(evaluateLimits({ limits, stepsCompleted: 0, startedAt: t0, now: at(1), spendUsd: 1 })).toEqual({ limit: "max_spend", value: 1 });
    expect(evaluateLimits({ limits: { ...limits, maxSpendUsd: null }, stepsCompleted: 0, startedAt: t0, now: at(1), spendUsd: 999 })).toBeNull();
  });

  it("checks steps, then duration, then spend when several are exceeded", () => {
    expect(evaluateLimits({ limits, stepsCompleted: 9, startedAt: t0, now: at(999), spendUsd: 9 })?.limit).toBe("max_steps");
    expect(evaluateLimits({ limits, stepsCompleted: 0, startedAt: t0, now: at(999), spendUsd: 9 })?.limit).toBe("max_duration");
  });
});

describe("remainingLimits", () => {
  it("computes what is left for the heartbeat, never negative", () => {
    expect(remainingLimits({ limits, stepsCompleted: 1, startedAt: t0, now: at(10), spendUsd: 0.25 })).toEqual({ stepsLeft: 2, secondsLeft: 50, spendLeftUsd: 0.75 });
    expect(remainingLimits({ limits, stepsCompleted: 7, startedAt: t0, now: at(500), spendUsd: 5 })).toEqual({ stepsLeft: 0, secondsLeft: 0, spendLeftUsd: 0 });
    expect(remainingLimits({ limits: { ...limits, maxSpendUsd: null }, stepsCompleted: 0, startedAt: t0, now: at(0), spendUsd: 0 }).spendLeftUsd).toBeNull();
  });
});
