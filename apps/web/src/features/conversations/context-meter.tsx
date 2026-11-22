import { Button } from "@heroui/react";
import type { ContextMeter as Meter } from "@nexus/contracts";

const pct = (share: number): number => Math.round(share * 100);
const tokens = (n: number): string => n.toLocaleString();
const money = (usd: number): string => `$${usd < 1 ? usd.toFixed(4) : usd.toFixed(2)}`;

export interface ContextMeterProps {
  readonly meter: Meter;
  /** The model the agent uses NOW; when it differs from the one the number was measured with, the label says so. */
  readonly currentModelId?: string | null | undefined;
  /** Offered at `suggestHandoff`: continue in a new conversation with a note. */
  readonly onHandoff?: (() => void) | undefined;
  readonly busy?: boolean;
}

/**
 * How full the conversation is (FR-026, R9): the share of the model's window the last reply step used, as the provider reported it.
 * With an unknown window only the tokens are shown (never a made-up percentage); `assumed_default` is marked "≈". The bar marks the
 * send limit when it is lower than the window (a probed window keeps 10 % for the reply).
 */
export function ContextMeter({ meter, currentModelId, onHandoff, busy = false }: ContextMeterProps) {
  const known = meter.windowTokens !== null && meter.share !== null;
  const share = meter.share ?? 0;
  const approx = meter.windowSource === "assumed_default";
  const limitAt = known && meter.limitTokens !== null && meter.windowTokens !== null && meter.limitTokens < meter.windowTokens ? Math.round((meter.limitTokens / meter.windowTokens) * 100) : null;
  const measuredElsewhere = meter.measuredModelId !== null && currentModelId !== undefined && currentModelId !== null && meter.measuredModelId !== currentModelId;
  const tone = share >= 0.9 ? "var(--nx-status-danger)" : share >= 0.6 ? "var(--nx-status-attention)" : "var(--nx-status-success)";
  const limitLabel = `limit: 90 % of the ${approx ? "assumed" : "probed"} window, the rest is kept for the reply`;

  return (
    <div className="flex flex-col gap-1 text-xs text-[var(--nx-ink-2)]" data-testid="context-meter" data-suggest={meter.suggestHandoff}>
      {known ? (
        <>
          <div
            role="meter"
            aria-label="Conversation size"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.min(100, pct(share))}
            aria-valuetext={`${approx ? "about " : ""}${String(pct(share))} % of the model's window`}
            className="relative h-2 w-full overflow-hidden rounded-full bg-[var(--nx-surface-3)]"
          >
            <div className="h-full" style={{ width: `${String(Math.min(100, pct(share)))}%`, background: tone }} />
            {limitAt !== null ? <div className="absolute inset-y-0 w-0.5 bg-[var(--nx-ink-1)]" style={{ left: `${String(limitAt)}%` }} title={limitLabel} data-testid="meter-limit" /> : null}
          </div>
          <p data-testid="meter-text">
            <span className="font-medium text-[var(--nx-ink-1)]">{approx ? "≈ " : ""}{pct(share)} %</span> of the model's window · {tokens(meter.usedTokens)} / {tokens(meter.windowTokens ?? 0)} tokens
          </p>
          {limitAt !== null ? <p data-testid="meter-limit-text">{limitLabel}</p> : null}
        </>
      ) : (
        <p data-testid="meter-text">{tokens(meter.usedTokens)} tokens used · the model's window size is unknown</p>
      )}
      {measuredElsewhere ? <p data-testid="meter-measured">measured with {meter.measuredModelId}</p> : null}
      <p data-testid="meter-cost">
        {meter.costUsd > 0 ? `Cost so far ${money(meter.costUsd)}` : meter.costPartial ? "Cost unknown" : "No cost yet"}
        {meter.costPartial && meter.costUsd > 0 ? " (some costs unknown)" : meter.costPartial ? " (some costs unknown)" : ""}
      </p>
      {meter.suggestHandoff ? (
        <div className="flex flex-wrap items-center gap-2" role="status" data-testid="meter-suggestion">
          <span>This conversation is getting long.</span>
          {onHandoff ? <Button size="sm" isDisabled={busy} onPress={onHandoff}>Continue in a new conversation</Button> : null}
        </div>
      ) : null}
    </div>
  );
}
