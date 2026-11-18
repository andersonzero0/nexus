import type { Dashboard } from "@nexus/contracts";
import { RESOURCE_STATUSES } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { StatusMark } from "../../shared/ui/status-mark";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { useAgents } from "../agents/api";
import { useDashboard, useDashboardLive } from "./api";
import { SectionEmpty } from "./empty-states";
import { fmtRate } from "./format";
import { QuickActions } from "./quick-actions";

function Tile({ label, value, hint, testId }: { label: string; value: string; hint?: string; testId: string }) {
  return (
    <div className="nx-card p-3" data-testid={testId}>
      <dt className="text-xs text-[var(--nx-ink-2)]">{label}</dt>
      <dd className="text-[length:var(--nx-text-2xl)] font-semibold leading-tight">{value}</dd>
      {hint ? <dd className="text-xs text-[var(--nx-ink-2)]">{hint}</dd> : null}
    </div>
  );
}

function Section({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-[length:var(--nx-text-md)] font-semibold">{title}</h3>
      {children}
    </section>
  );
}

const time = (iso: string): string => new Date(iso).toLocaleTimeString();

function Body({ d, onCreateAgent, onJump }: { d: Dashboard; onCreateAgent: () => void; onJump: (blockKey: string) => void }) {
  const agents = useAgents();
  const m = d.metrics;
  return (
    <div className="flex flex-col gap-5" data-testid="overview">
      <dl className="grid grid-cols-2 gap-2" aria-label="Metrics">
        <Tile testId="metric-executions24h" label="Tasks in the last 24 h" value={String(m.executions24h)} />
        <Tile testId="metric-success" label="Success rate (24 h)" value={fmtRate(m.successRate24h)} hint={m.successRate24h === null ? "no task finished yet" : "finished, not cancelled"} />
        <Tile testId="metric-active" label="Running now" value={String(m.activeExecutions)} />
        <Tile testId="metric-environments" label="Machines up" value={`${String(m.runningEnvironments)} of ${String(d.environments.total)}`} />
      </dl>

      <QuickActions agents={agents.data ?? []} active={d.executions.active} pendingCount={m.pendingApprovals} onCreateAgent={onCreateAgent} />

      <Section title="Waiting for you" id="ov-approvals">
        {d.pendingApprovals.length === 0 ? (
          <SectionEmpty section="approvals" />
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Pending approvals" data-testid="ov-pending">
            {d.pendingApprovals.map((a) => (
              <li key={a.id} className="nx-card nx-card-attention border-2 p-3">
                <Link to="/executions/$executionId" params={{ executionId: a.executionId }} className="block" data-testid="ov-open-approval">
                  <span className="font-medium">{a.agent.name}</span> wants to run <span className="font-mono text-sm">{a.operation}</span>
                  {a.resource ? <> on {a.resource.name}</> : null}
                  <span className="block text-sm underline">Review and decide</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Running now" id="ov-active">
        {d.executions.active.length === 0 ? (
          <SectionEmpty section="active" />
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Active executions" data-testid="ov-active">
            {d.executions.active.map((e) => (
              <li key={e.id} className="nx-card flex flex-wrap items-center justify-between gap-2 p-3">
                <span className="min-w-0"><span className="font-medium">{e.agent.name}</span> <span className="text-sm text-[var(--nx-ink-2)]">{e.task.slice(0, 60)}</span></span>
                <span className="flex items-center gap-2">
                  <StatusMark domain="execution" value={e.state} size="sm" />
                  <Link to="/executions/$executionId" params={{ executionId: e.id }} className="text-sm underline" data-testid="ov-open-monitor">Live view</Link>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Recently finished" id="ov-recent">
        {d.executions.recent.length === 0 ? (
          <SectionEmpty section="recent" />
        ) : (
          <ul className="flex flex-col gap-1" aria-label="Recent executions">
            {d.executions.recent.slice(0, 5).map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <Link to="/executions/$executionId" params={{ executionId: e.id }} className="underline">{e.agent.name} — {e.task.slice(0, 40)}</Link>
                <StatusMark domain="execution" value={e.state} size="sm" />
              </li>
            ))}
          </ul>
        )}
        <Link to="/executions" className="text-sm underline">All executions</Link>
      </Section>

      <Section title="Machines" id="ov-envs">
        {d.environments.items.length === 0 ? (
          <SectionEmpty section="environments" />
        ) : (
          <ul className="flex flex-col gap-1" aria-label="Machines">
            {d.environments.items.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-2 text-sm">
                <button type="button" className="underline" onClick={() => { onJump(`env:${e.id}`); }}>{e.name}</button>
                <StatusMark domain="environment" value={e.status} size="sm" />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Resources" id="ov-resources">
        {d.resources.total === 0 ? (
          <SectionEmpty section="resources" />
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label="Resources by status" data-testid="ov-resources">
            {RESOURCE_STATUSES.filter((s) => d.resources.byStatus[s] > 0).map((s) => (
              <li key={s} className="flex items-center gap-1 text-sm"><strong>{d.resources.byStatus[s]}</strong> <StatusMark domain="resource" value={s} size="sm" /></li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Agents" id="ov-agents">
        {d.agents.total === 0 ? (
          <SectionEmpty section="agents" />
        ) : (
          <p className="text-sm" data-testid="ov-agents">
            <strong>{d.agents.total}</strong> in total: {d.agents.enabled} ready, {d.agents.misconfigured} need setup, {d.agents.disabled} disabled.
          </p>
        )}
      </Section>

      <Section title="What happened lately" id="ov-events">
        {d.recentEvents.length === 0 ? (
          <SectionEmpty section="events" />
        ) : (
          <ol className="flex flex-col gap-1" aria-label="Recent events" data-testid="ov-events">
            {d.recentEvents.map((e) => (
              <li key={`${e.executionId}:${String(e.seq)}`} className="text-sm">
                <time className="text-xs text-[var(--nx-ink-2)]" dateTime={e.at}>{time(e.at)}</time>{" "}
                <Link to="/executions/$executionId" params={{ executionId: e.executionId }} className="underline">{e.agent.name}</Link>: {e.summary}
              </li>
            ))}
          </ol>
        )}
      </Section>
    </div>
  );
}

/** The platform at a glance, docked next to the canvas (FR-060/061; the canvas took over the dashboard's role in spec 002). */
export function OverviewPanel({ onCreateAgent, onJump }: { onCreateAgent: () => void; onJump: (blockKey: string) => void }) {
  useDashboardLive();
  const dash = useDashboard();
  return (
    <>
      <h2 className="text-[length:var(--nx-text-xl)]">Overview</h2>
      <p className="text-sm text-[var(--nx-ink-2)]">Everything that is running, waiting or has gone wrong, updated live.</p>
      {dash.isPending ? <LoadingState label="Loading the overview…" skeleton /> : null}
      {dash.isError ? <ErrorState error={dash.error} onRetry={() => void dash.refetch()} /> : null}
      {dash.isSuccess ? <Body d={dash.data} onCreateAgent={onCreateAgent} onJump={onJump} /> : null}
    </>
  );
}
