import { Button } from "@heroui/react";
import type { ExecutionState } from "@nexus/contracts";
import { Link, useParams } from "@tanstack/react-router";
import { Chip } from "../../shared/ui/dialog";
import { ErrorState, LoadingState, PageLayout, QueryState } from "../../shared/ui/states";
import { useCancelExecution, useExecution, useExecutionEvents, useExecutions } from "./api";
import { useExecutionLive, useExecutionsListLive } from "./live-cache";
import { ExecutionControls } from "../monitor/controls";
import { Monitor } from "../monitor/monitor";
import { ACTIVITY_LABEL } from "./timeline";

const ACTIVE: readonly ExecutionState[] = ["queued", "initializing", "running", "waiting_for_approval", "paused"];
const stateTone = (s: ExecutionState) => (s === "completed" ? "success" : s === "failed" || s === "interrupted" ? "danger" : s === "cancelled" ? "warning" : "neutral");

const fmtDuration = (ms: number | null): string => (ms === null ? "—" : ms < 1000 ? `${String(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

export function ExecutionPage() {
  const { executionId } = useParams({ from: "/executions/$executionId" });
  useExecutionLive(executionId);
  const detail = useExecution(executionId);
  const events = useExecutionEvents(executionId);
  const cancel = useCancelExecution(executionId);

  if (detail.isPending) return <LoadingState label="Loading execution…" skeleton />;
  if (detail.isError) return <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />;
  const d = detail.data;
  const active = ACTIVE.includes(d.state);

  return (
    <PageLayout
      title={d.agent.name}
      description={d.task}
      actions={active ? <Button variant="danger-soft" isDisabled={cancel.isPending || d.cancelRequestedAt !== null} onPress={() => { cancel.mutate(); }}>{d.cancelRequestedAt ? "Cancelling…" : "Cancel"}</Button> : undefined}
      execution={
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3" data-testid="execution-status">
            <Chip tone={stateTone(d.state)}>{d.state.replaceAll("_", " ")}</Chip>
            <span role="status" aria-live="polite" data-testid="activity">{ACTIVITY_LABEL[d.activity]}</span>
            <span className="text-sm text-muted">{String(d.stepCount)} steps · {fmtDuration(d.durationMs)} · started {d.startedAt ? new Date(d.startedAt).toLocaleTimeString() : "—"}</span>
          </div>
          {active ? <ExecutionControls detail={d} /> : null}
          {cancel.isError ? <ErrorState error={cancel.error} title="Could not cancel" /> : null}
          {d.result ? <section aria-label="Result" className="rounded-[var(--nx-radius-md)] border border-success p-4"><h2 className="font-semibold">Result</h2><p className="whitespace-pre-wrap" data-testid="result">{d.result}</p></section> : null}
          {d.error ? <div role="alert" className="rounded-[var(--nx-radius-md)] border border-danger p-4"><p className="font-semibold">{d.error.code}</p><p>{d.error.message}</p></div> : null}
        </div>
      }
      monitoring={events.isPending ? <LoadingState label="Loading timeline…" skeleton /> : events.isError ? <ErrorState error={events.error} onRetry={() => void events.refetch()} /> : <Monitor detail={d} events={events.data} />}
    />
  );
}

export function ExecutionsPage() {
  useExecutionsListLive();
  const list = useExecutions();
  return (
    <PageLayout title="Executions" description="Every task your agents have run.">
      <QueryState query={list} isEmpty={(p) => p.items.length === 0} empty={{ title: "No executions yet", description: "Run a task from the Agents page." }} loadingLabel="Loading executions…">
        {(page) => (
          <ul className="flex flex-col gap-3" aria-label="Executions">
            {page.items.map((x) => (
              <li key={x.id} className="rounded-[var(--nx-radius-md)] border border-separator p-4">
                <Link to="/executions/$executionId" params={{ executionId: x.id }} className="flex flex-wrap items-center justify-between gap-2">
                  <span><span className="font-medium">{x.agent.name}</span> <span className="text-muted">— {x.task.slice(0, 100)}</span></span>
                  <Chip tone={stateTone(x.state)}>{x.state.replaceAll("_", " ")}</Chip>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </QueryState>
    </PageLayout>
  );
}

