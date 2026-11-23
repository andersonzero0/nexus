import type { QualityRow } from "@nexus/contracts";
import { useMemo, useState } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../shared/ui/states";
import { useAgentQuality } from "./api";

const PERIODS = [{ id: "7", label: "Last 7 days" }, { id: "30", label: "Last 30 days" }, { id: "90", label: "Last 90 days" }] as const;

export function periodOf(days: number, today = new Date()): { from: string; to: string } {
  const day = (d: Date): string => d.toISOString().slice(0, 10);
  return { from: day(new Date(today.getTime() - (days - 1) * 86_400_000)), to: day(today) };
}

const pct = (r: { count: number; rate: number | null }): string => (r.rate === null ? "–" : `${String(r.count)} (${String(Math.round(r.rate * 100))}%)`);

const COLUMNS: ReadonlyArray<{ title: string; of: (r: QualityRow) => { count: number; rate: number | null } }> = [
  { title: "Wrong names", of: (r) => r.nameRejection },
  { title: "Ended after a failure", of: (r) => r.endedAfterFailure },
  { title: "Recovered", of: (r) => r.recovered },
  { title: "Denied", of: (r) => r.permissionDenied },
  { title: "Made up", of: (r) => r.labels.invented },
  { title: "Said done, did not", of: (r) => r.labels.doneWithoutDoing },
  { title: "Did more than asked", of: (r) => r.labels.beyondRequest },
  { title: "Other", of: (r) => r.labels.other },
];

function Table({ caption, rows }: { caption: string; rows: ReadonlyArray<{ name: string; row: QualityRow }> }) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full text-left text-sm">
        <caption className="mb-1 text-left font-medium">{caption}</caption>
        <thead>
          <tr><th scope="col">&nbsp;</th><th scope="col">Runs</th>{COLUMNS.map((c) => <th key={c.title} scope="col">{c.title}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <th scope="row" className="font-normal">{r.name}</th>
              <td className="tabular-nums">{r.row.runs}</td>
              {COLUMNS.map((c) => <td key={c.title} className="tabular-nums">{pct(c.of(r.row))}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The "Quality" tab of an agent: automatic signals and the owner's labels per base version and model (spec 004, FR-061). */
export function QualityTab({ agentId }: { agentId: string }) {
  const [days, setDays] = useState("30");
  const period = useMemo(() => periodOf(Number(days)), [days]);
  const q = useAgentQuality(agentId, period);
  return (
    <div className="flex flex-col gap-4" data-testid="quality-tab">
      <label className="flex items-center gap-2 text-sm">Period
        <select className="nx-field p-1" value={days} onChange={(e) => { setDays(e.target.value); }}>
          {PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      {q.isPending ? <LoadingState label="Loading the quality view…" /> : null}
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.data && q.data.totals.runs === 0 && q.data.totals.labels.invented.count + q.data.totals.labels.doneWithoutDoing.count + q.data.totals.labels.beyondRequest.count + q.data.totals.labels.other.count === 0 ? (
        <EmptyState title="No finished runs in this period" description="Runs and the problems you mark on replies will show here, per version of the base prompt and per model." />
      ) : null}
      {q.data && q.data.byBase.length > 0 ? (
        <>
          <Table caption="All runs" rows={[{ name: "Total", row: q.data.totals }]} />
          {q.data.comparison ? (
            <section aria-label="Current and previous version" data-testid="quality-comparison">
              <Table
                caption={q.data.current ? `Current: ${q.data.current.baseMode} v${String(q.data.current.baseVersion)} against ${q.data.comparison.previousVersion === null ? "no earlier version in this period" : `v${String(q.data.comparison.previousVersion)}`}` : "Current and previous"}
                rows={[{ name: "Current", row: q.data.comparison.current }, ...(q.data.comparison.previous ? [{ name: `Previous (v${String(q.data.comparison.previousVersion ?? 0)})`, row: q.data.comparison.previous }] : [])]}
              />
            </section>
          ) : null}
          <Table caption="By base prompt" rows={q.data.byBase.map((b) => ({ name: `${b.baseMode}${b.baseMode === "default" || b.baseMode === "custom" ? ` v${String(b.baseVersion)}` : ""}`, row: b }))} />
          <Table caption="By model" rows={q.data.byModel.map((m) => ({ name: m.modelId, row: m }))} />
        </>
      ) : null}
    </div>
  );
}
