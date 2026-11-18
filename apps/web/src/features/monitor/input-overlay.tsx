import { useEffect, useState } from "react";
import { overlayMark, type InputActivity } from "./monitor-model";

const VISIBLE_MS = 1500;

/** Marks what the agent just did on the desktop (click position, typing, keys). Decorative: the timeline carries the same facts. */
export function InputOverlay({ input, resolution }: { input: InputActivity | null; resolution: { width: number; height: number } | null }) {
  const seq = input?.seq ?? null;
  const [shownSeq, setShownSeq] = useState<number | null>(null);
  useEffect(() => {
    if (seq === null) return;
    setShownSeq(seq);
    const t = setTimeout(() => { setShownSeq((s) => (s === seq ? null : s)); }, VISIBLE_MS);
    return () => { clearTimeout(t); };
  }, [seq]);
  if (!input || shownSeq !== input.seq) return null;
  const mark = overlayMark(input, resolution);
  return (
    <div className="pointer-events-none absolute inset-0" data-testid="input-overlay" data-kind={mark.kind}>
      {mark.leftPct !== null && mark.topPct !== null ? (
        <span
          aria-hidden="true"
          className="absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--nx-status-attention)] bg-[color-mix(in_oklch,var(--nx-status-attention)_30%,transparent)]"
          style={{ left: `${String(mark.leftPct)}%`, top: `${String(mark.topPct)}%` }}
        />
      ) : null}
      <p role="status" className="absolute bottom-2 left-2 max-w-[90%] truncate rounded-[var(--nx-radius-md)] bg-background/90 px-2 py-1 text-xs text-[var(--nx-ink-1)]">
        {mark.label}
      </p>
    </div>
  );
}
