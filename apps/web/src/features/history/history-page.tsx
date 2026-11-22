import { Button } from "@heroui/react";
import { EXECUTION_STATES, type ExecutionState, type HistoryItem } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";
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

/**
 * A conversation in the history (spec 003, SC-007): one entry, however many messages it had, once a reply of it used a tool. It
 * expands to those tool-using replies; each opens the normal execution page. Plain chat never shows up here.
 */
function ConversationHistoryItem({ item }: { item: Extract<HistoryItem, { kind: "conversation" }> }) {
  const [open, setOpen] = useState(false);
  const c = item.conversation;
  const id = useId();
  return (
    <li className="nx-card p-4" data-testid="history-conversation" data-conversation-id={c.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          <Link to="/" search={{ open: `agent:${c.agent.id}`, conversation: c.id }} className="font-medium underline">{c.title}</Link>{" "}
          <span className="text-[var(--nx-ink-2)]">— conversation with {c.agent.name}</span>
          <span className="block text-xs text-[var(--nx-ink-2)]">
            <time dateTime={c.lastToolTurnAt}>{new Date(c.lastToolTurnAt).toLocaleString()}</time> · {String(c.toolTurns)} {c.toolTurns === 1 ? "reply" : "replies"} used tools · {fmtCost(c.costPartial ? null : c.costUsd)}
          </span>
        </span>
        <Button size="sm" variant="secondary" aria-expanded={open} aria-controls={id} onPress={() => { setOpen((o) => !o); }}>{open ? "Hide replies" : "Show replies"}</Button>
      </div>
      {open ? (
        <ul id={id} aria-label={`Replies of ${c.title} that used tools`} className="mt-3 flex flex-col gap-2 border-t border-[var(--nx-line)] pt-3">
          {c.replies.map((r) => (
            <li key={r.id} data-testid="history-conversation-reply">
              <Link to="/executions/$executionId" params={{ executionId: r.id }} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>Reply {String(r.number)} <span className="text-[var(--nx-ink-2)]">— {r.task.slice(0, 80)}</span></span>
                <StatusMark domain="execution" value={r.state} />
              </Link>
            </li>
          ))}
          {c.toolTurns > c.replies.length ? <li className="text-xs text-[var(--nx-ink-2)]">Open the conversation to see the other {String(c.toolTurns - c.replies.length)} replies.</li> : null}
        </ul>
      ) : null}
    </li>
  );
}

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
    <PageLayout title="Executions" description="Every task your agents have run, and the conversations where they used tools." actions={<BackToWorkspace />}>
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
            {items.map((item) =>
              item.kind === "execution" ? (
                <li key={item.execution.id} className="nx-card p-4" data-state={item.execution.state}>
                  <Link to="/executions/$executionId" params={{ executionId: item.execution.id }} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <span className="font-medium">{item.execution.agent.name}</span> <span className="text-[var(--nx-ink-2)]">— {item.execution.task.slice(0, 100)}</span>
                      <span className="block text-xs text-[var(--nx-ink-2)]">
                        <time dateTime={item.execution.createdAt}>{new Date(item.execution.createdAt).toLocaleString()}</time> · {fmtDuration(item.execution.durationMs)} · {fmtCost(item.execution.estCostUsd)}
                      </span>
                    </span>
                    <StatusMark domain="execution" value={item.execution.state} />
                  </Link>
                </li>
              ) : (
                <ConversationHistoryItem key={item.conversation.id} item={item} />
              ),
            )}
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
