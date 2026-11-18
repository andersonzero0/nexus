import { Button } from "@heroui/react";
import { EXECUTION_STATES, type ExecutionState } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { BackToWorkspace } from "../../shared/ui/back-to-workspace";
import { StatusMark } from "../../shared/ui/status-mark";
import { statusEntry } from "../../shared/ui/status-vocabulary";
import { EmptyState, ErrorState, LoadingState, PageLayout } from "../../shared/ui/states";
import { useAgents } from "../agents/api";
import { useExecutionsListLive } from "../executions/live-cache";
import { useHistory, type HistoryFilter } from "./api";
import { fmtCost, fmtDuration } from "./format";

const FIELD = "nx-field px-2 py-1.5";

/** Start of the picked local day / end of the picked local day, as ISO instants. */
const dayStart = (d: string): string => new Date(`${d}T00:00:00`).toISOString();
const dayEnd = (d: string): string => new Date(`${d}T23:59:59.999`).toISOString();

/** Everything the agents ran, with filters (agent, status, dates). Statuses carry icon + text, so a failed, cancelled and interrupted run are never alike. */
export function HistoryPage() {
  useExecutionsListLive();
  const agents = useAgents();
  const [agentId, setAgentId] = useState("");
  const [state, setState] = useState<ExecutionState | "">("");
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const filter = useMemo<HistoryFilter>(
    () => ({ ...(agentId ? { agentId } : {}), ...(state ? { state } : {}), ...(fromDay ? { from: dayStart(fromDay) } : {}), ...(toDay ? { to: dayEnd(toDay) } : {}) }),
    [agentId, state, fromDay, toDay],
  );
  const history = useHistory(filter);
  const items = history.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = Object.keys(filter).length > 0;
  const clear = (): void => {
    setAgentId("");
    setState("");
    setFromDay("");
    setToDay("");
  };

  return (
    <PageLayout title="Executions" description="Every task your agents have run." actions={<BackToWorkspace />}>
      <form className="nx-card mb-4 flex flex-wrap items-end gap-3 p-4" aria-label="Filter executions" onSubmit={(e) => { e.preventDefault(); }}>
        <label className="flex flex-col gap-1 text-sm">
          Agent
          <select className={FIELD} value={agentId} onChange={(e) => { setAgentId(e.target.value); }}>
            <option value="">All agents</option>
            {(agents.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Status
          <select className={FIELD} value={state} onChange={(e) => { setState(e.target.value as ExecutionState | ""); }}>
            <option value="">Any status</option>
            {EXECUTION_STATES.map((s) => (
              <option key={s} value={s}>{statusEntry("execution", s).label}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          From
          <input type="date" className={FIELD} value={fromDay} max={toDay || undefined} onChange={(e) => { setFromDay(e.target.value); }} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          To
          <input type="date" className={FIELD} value={toDay} min={fromDay || undefined} onChange={(e) => { setToDay(e.target.value); }} />
        </label>
        {filtered ? <Button variant="secondary" onPress={clear}>Clear filters</Button> : null}
      </form>

      {history.isPending ? <LoadingState label="Loading executions…" skeleton /> : null}
      {history.isError ? <ErrorState error={history.error} onRetry={() => void history.refetch()} /> : null}
      {history.isSuccess && items.length === 0 ? (
        filtered ? (
          <EmptyState title="No executions match these filters" description="Try a wider date range or another status." action={<Button variant="secondary" onPress={clear}>Clear filters</Button>} />
        ) : (
          <EmptyState companion="executions" title="No executions yet" description="Run a task from the Agents page." />
        )
      ) : null}
      {history.isSuccess && items.length > 0 ? (
        <>
          <ul className="flex flex-col gap-3" aria-label="Executions">
            {items.map((x) => (
              <li key={x.id} className="nx-card p-4" data-state={x.state}>
                <Link to="/executions/$executionId" params={{ executionId: x.id }} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <span className="font-medium">{x.agent.name}</span> <span className="text-[var(--nx-ink-2)]">— {x.task.slice(0, 100)}</span>
                    <span className="block text-xs text-[var(--nx-ink-2)]">
                      <time dateTime={x.createdAt}>{new Date(x.createdAt).toLocaleString()}</time> · {fmtDuration(x.durationMs)} · {fmtCost(x.estCostUsd)}
                    </span>
                  </span>
                  <StatusMark domain="execution" value={x.state} />
                </Link>
              </li>
            ))}
          </ul>
          {history.hasNextPage ? (
            <div className="mt-4 flex justify-center">
              <Button variant="secondary" isDisabled={history.isFetchingNextPage} onPress={() => void history.fetchNextPage()}>
                {history.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </PageLayout>
  );
}
