import { Button } from "@heroui/react";
import type { AuditRecord } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { BackToWorkspace } from "../../shared/ui/back-to-workspace";
import { Chip } from "../../shared/ui/dialog";
import { EmptyState, ErrorState, LoadingState, PageLayout } from "../../shared/ui/states";
import { useAuditRecords } from "../history/api";

const FIELD = "nx-field px-2 py-1.5";
/** The actions the platform records (FR-056); the select narrows by exact action, `All` shows everything. */
const ACTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "All actions" },
  { value: "execution.*", label: "Executions (submitted, cancelled, deleted)" },
  { value: "operation.*", label: "Tool operations (allowed, denied)" },
  { value: "grant.*", label: "Access grants" },
  { value: "approval.*", label: "Approvals" },
  { value: "credential.*", label: "Credentials" },
  { value: "environment.*", label: "Environments" },
  { value: "resource.*", label: "Resources" },
  { value: "agent.*", label: "Agents" },
  { value: "settings.*", label: "Settings" },
  { value: "auth.*", label: "Sign-in" },
];
const TONE = { success: "success", denied: "danger", failed: "danger" } as const;
const dayStart = (d: string): string => new Date(`${d}T00:00:00`).toISOString();
const dayEnd = (d: string): string => new Date(`${d}T23:59:59.999`).toISOString();

const detailsText = (d: Record<string, unknown>): string => {
  const keys = Object.keys(d);
  return keys.length === 0 ? "" : keys.map((k) => `${k}: ${typeof d[k] === "string" ? d[k] : JSON.stringify(d[k])}`).join(" · ");
};

function Row({ r }: { r: AuditRecord }) {
  return (
    <li className="nx-card flex flex-col gap-1 p-3" data-testid="audit-row" data-action={r.action}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{r.action}</span>
        <Chip tone={TONE[r.outcome]}>{r.outcome}</Chip>
        <span className="text-sm text-[var(--nx-ink-2)]">by {r.actorKind}</span>
        <time className="text-sm text-[var(--nx-ink-2)]" dateTime={r.at}>{new Date(r.at).toLocaleString()}</time>
      </div>
      <p className="text-sm text-[var(--nx-ink-2)]">
        {r.targetKind}
        {r.executionId ? <> · execution <span className="font-mono">{r.executionId.slice(-8)}</span></> : null}
        {r.executionId ? <> · <Link to="/executions/$executionId" params={{ executionId: r.executionId }} className="underline">open</Link></> : null}
      </p>
      {detailsText(r.details) ? <p className="break-words text-sm text-[var(--nx-ink-2)]">{detailsText(r.details)}</p> : null}
    </li>
  );
}

/** The append-only trail of sensitive actions. It outlives the executions, agents and resources it mentions. */
export function AuditPage() {
  const [action, setAction] = useState("");
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const query = useMemo(() => ({ ...(action ? { action } : {}), ...(fromDay ? { from: dayStart(fromDay) } : {}), ...(toDay ? { to: dayEnd(toDay) } : {}) }), [action, fromDay, toDay]);
  const audit = useAuditRecords(query);
  const rows = audit.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = Object.keys(query).length > 0;
  return (
    <PageLayout title="Audit" description="A permanent record of sensitive actions: who asked, what was decided, and when." actions={<BackToWorkspace />}>
      <form className="nx-card mb-4 flex flex-wrap items-end gap-3 p-4" aria-label="Filter audit records" onSubmit={(e) => { e.preventDefault(); }}>
        <label className="flex flex-col gap-1 text-sm">
          Action
          <select className={FIELD} value={action} onChange={(e) => { setAction(e.target.value); }}>
            {ACTIONS.map((a) => (<option key={a.value} value={a.value}>{a.label}</option>))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">From<input type="date" className={FIELD} value={fromDay} max={toDay || undefined} onChange={(e) => { setFromDay(e.target.value); }} /></label>
        <label className="flex flex-col gap-1 text-sm">To<input type="date" className={FIELD} value={toDay} min={fromDay || undefined} onChange={(e) => { setToDay(e.target.value); }} /></label>
        {filtered ? <Button variant="secondary" onPress={() => { setAction(""); setFromDay(""); setToDay(""); }}>Clear filters</Button> : null}
      </form>
      {audit.isPending ? <LoadingState label="Loading the audit trail…" skeleton /> : null}
      {audit.isError ? <ErrorState error={audit.error} onRetry={() => void audit.refetch()} /> : null}
      {audit.isSuccess && rows.length === 0 ? <EmptyState title={filtered ? "No records match these filters" : "Nothing recorded yet"} description={filtered ? "Try a wider date range or another action." : "Sensitive actions such as running a task, granting access or deciding an approval appear here."} /> : null}
      {audit.isSuccess && rows.length > 0 ? (
        <>
          <ul className="flex flex-col gap-2" aria-label="Audit records">{rows.map((r) => (<Row key={r.id} r={r} />))}</ul>
          {audit.hasNextPage ? (
            <div className="mt-4 flex justify-center">
              <Button variant="secondary" isDisabled={audit.isFetchingNextPage} onPress={() => void audit.fetchNextPage()}>{audit.isFetchingNextPage ? "Loading…" : "Load more"}</Button>
            </div>
          ) : null}
        </>
      ) : null}
    </PageLayout>
  );
}
