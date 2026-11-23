import { Button } from "@heroui/react";
import type { ExecutionState } from "@nexus/contracts";
import { Link, useParams } from "@tanstack/react-router";
import { BackToWorkspace } from "../../shared/ui/back-to-workspace";
import { ErrorState, LoadingState, PageLayout } from "../../shared/ui/states";
import { useCancelExecution, useExecution, useExecutionEvents } from "./api";
import { useExecutionLive } from "./live-cache";
import { ExecutionDetails } from "../history/execution-details";
import { ExecutionControls } from "../monitor/controls";
import { Monitor } from "../monitor/monitor";
import { ACTIVITY_LABEL } from "./timeline";
import { StatusMark } from "../../shared/ui/status-mark";
import { RunPromptDisclosure } from "../prompt/run-prompt-panel";
import { useAgent } from "../agents/api";
import { LabelMenu } from "../quality/label-menu";
import { TeachDialog } from "../teach/teach-dialog";
import { useState } from "react";

const ACTIVE: readonly ExecutionState[] = ["queued", "initializing", "running", "waiting_for_approval", "paused"];

const fmtDuration = (ms: number | null): string => (ms === null ? "—" : ms < 1000 ? `${String(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

export function ExecutionPage() {
  const { executionId } = useParams({ from: "/executions/$executionId" });
  useExecutionLive(executionId);
  const detail = useExecution(executionId);
  const events = useExecutionEvents(executionId);
  const cancel = useCancelExecution(executionId);
  const agentData = useAgent(detail.data?.agent.id ?? null);
  const [teaching, setTeaching] = useState(false);

  if (detail.isPending) return <LoadingState label="Loading execution…" skeleton />;
  if (detail.isError) return <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />;
  const d = detail.data;
  const active = ACTIVE.includes(d.state);

  return (
    <PageLayout
      title={d.agent.name}
      description={d.task}
      actions={
        <>
          <BackToWorkspace />
          {active ? <Button variant="danger-soft" isDisabled={cancel.isPending || d.cancelRequestedAt !== null} onPress={() => { cancel.mutate(); }}>{d.cancelRequestedAt ? "Cancelling…" : "Cancel"}</Button> : undefined}
        </>
      }
      execution={
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3" data-testid="execution-status">
            <StatusMark domain="execution" value={d.state} />
            <span role="status" aria-live="polite" data-testid="activity">{ACTIVITY_LABEL[d.activity]}</span>
            <span className="text-sm text-[var(--nx-ink-2)]">{String(d.stepCount)} steps · {fmtDuration(d.durationMs)} · started {d.startedAt ? new Date(d.startedAt).toLocaleTimeString() : "—"}</span>
          </div>
          {d.conversation ? (
            <p className="text-sm" data-testid="part-of-conversation">
              Part of conversation <Link to="/" search={{ open: `agent:${d.agent.id}`, conversation: d.conversation.id }} className="underline">{d.conversation.title}</Link>
              <span className="text-[var(--nx-ink-2)]"> · reply {String(d.conversation.turnNumber)}</span>
            </p>
          ) : null}
          {active ? <ExecutionControls detail={d} /> : null}
          {cancel.isError ? <ErrorState error={cancel.error} title="Could not cancel" /> : null}
          {d.result ? <section aria-label="Result" className="rounded-[var(--nx-radius-md)] border border-[var(--nx-status-success)] p-4"><h2 className="font-semibold">Result</h2><p className="whitespace-pre-wrap" data-testid="result">{d.result}</p></section> : null}
          {d.error ? <div role="alert" className="nx-card nx-card-danger p-4"><p className="font-semibold">{d.error.code}</p><p>{d.error.message}</p></div> : null}
          <RunPromptDisclosure executionId={d.id} />
          {active ? null : <LabelMenu executionId={d.id} {...(d.result && agentData.data?.memoryMode === "persistent" ? { onTeach: () => { setTeaching(true); } } : {})} />}
          {!active && d.result && agentData.data?.memoryMode === "persistent" ? (
            <div><Button size="sm" variant="secondary" onPress={() => { setTeaching(true); }}>Teach this</Button></div>
          ) : null}
          <TeachDialog open={teaching} agentId={d.agent.id} link={{ executionId: d.id }} nextMessage={null} onClose={() => { setTeaching(false); }} />
          {active ? null : <ExecutionDetails detail={d} />}
        </div>
      }
      monitoring={events.isPending ? <LoadingState label="Loading timeline…" skeleton /> : events.isError ? <ErrorState error={events.error} onRetry={() => void events.refetch()} /> : <Monitor detail={d} events={events.data} />}
    />
  );
}
