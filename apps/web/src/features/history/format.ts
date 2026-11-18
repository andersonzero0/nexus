export const fmtDuration = (ms: number | null): string => (ms === null ? "—" : ms < 1000 ? `${String(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${String(Math.floor(ms / 60_000))} min ${String(Math.round((ms % 60_000) / 1000))} s`);

/** Estimated cost; `null` means the model has no price, which is different from free. */
export const fmtCost = (usd: number | null): string => (usd === null ? "cost unknown" : usd === 0 ? "$0.00" : usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`);

export const fmtBytes = (n: number): string => (n < 1024 ? `${String(n)} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
