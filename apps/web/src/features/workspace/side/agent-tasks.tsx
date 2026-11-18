import { Button } from "@heroui/react";
import { Link } from "@tanstack/react-router";
import { ErrorState } from "../../../shared/ui/states";
import { StatusMark } from "../../../shared/ui/status-mark";
import { useApprovals } from "../../approvals/api";
import { ApprovalCard } from "../../approvals/approval-card";
import { sortPending } from "../../approvals/approval-model";
import { useCancelExecution, useExecution, useExecutions } from "../../executions/api";
import { useExecutionLive, useExecutionsListLive } from "../../executions/live-cache";
import { ACTIVITY_LABEL } from "../../executions/timeline";
import { ExecutionControls } from "../../monitor/controls";
import { useWorkspaceActions } from "../actions";
import { isActiveState, truncateTask } from "../model/activity";
import type { ExecutionSummary } from "@nexus/contracts";

/** Pause / resume (explained when unavailable) and cancel for one live task, with the same rules as the live monitor. */
function ActiveTaskControls({ executionId }: { executionId: string }) {
  useExecutionLive(executionId);
  const detail = useExecution(executionId);
  const cancel = useCancelExecution(executionId);
  const { stale } = useWorkspaceActions();
  return (
    <div className="flex flex-col gap-1">
      {detail.data ? <ExecutionControls detail={detail.data} /> : null}
      <div>
        <Button size="sm" variant="danger-soft" isDisabled={stale || cancel.isPending || (detail.data?.cancelRequestedAt ?? null) !== null} onPress={() => { cancel.mutate(); }}>
          {(detail.data?.cancelRequestedAt ?? null) !== null ? "Cancelling…" : "Cancel task"}
        </Button>
      </div>
      {cancel.isError ? <ErrorState error={cancel.error} title="Could not cancel" /> : null}
    </div>
  );
}

function TaskRow({ execution: e }: { execution: ExecutionSummary }) {
  const active = isActiveState(e.state);
  return (
    <li className="nx-card flex flex-col gap-2 p-3" data-testid="agent-task" data-execution={e.id} data-state={e.state}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/executions/$executionId" params={{ executionId: e.id }} className="text-sm font-medium underline" title={e.task}>
          {truncateTask(e.task)}
        </Link>
        <StatusMark domain="execution" value={e.state} size="sm" />
      </div>
      {active ? (
        <>
          <p className="text-xs text-[var(--nx-ink-2)]" data-testid="agent-task-activity">{ACTIVITY_LABEL[e.activity]}</p>
          <ActiveTaskControls executionId={e.id} />
        </>
      ) : null}
    </li>
  );
}

/** Current and recent tasks of one agent, followed live, and the approvals waiting on it (FR-046). */
export function AgentTasks({ agentId }: { agentId: string }) {
  useExecutionsListLive();
  const executions = useExecutions({ agentId });
  const pending = useApprovals({ status: "pending" });
  const { stale } = useWorkspaceActions();
  const waiting = sortPending((pending.data ?? []).filter((a) => a.agent.id === agentId));
  const items = executions.data?.items ?? [];
  return (
    <>
      <section aria-label="Waiting for you" className="flex flex-col gap-2" data-testid="agent-waiting">
        <h3 className="text-sm font-medium">Waiting for you</h3>
        {stale ? <p className="text-sm text-[var(--nx-status-attention-ink)]" role="status">Out of date — reconnecting. Deciding is paused.</p> : null}
        {waiting.length === 0 ? (
          <p className="text-sm text-[var(--nx-ink-2)]">Nothing is waiting for you from this agent.</p>
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Pending approvals of this agent">
            {waiting.map((a) => (
              <ApprovalCard key={a.id} approval={a} highlight disabled={stale} />
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Tasks" className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Tasks</h3>
        {executions.isError ? <ErrorState error={executions.error} onRetry={() => void executions.refetch()} /> : null}
        {items.length === 0 && !executions.isPending ? <p className="text-sm text-[var(--nx-ink-2)]">No tasks yet. Give this agent one below.</p> : null}
        <ul className="flex flex-col gap-2" aria-label="Tasks of this agent">
          {items.map((e) => (
            <TaskRow key={e.id} execution={e} />
          ))}
        </ul>
      </section>
    </>
  );
}
