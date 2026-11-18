import type { ExecutionEvent } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { ErrorState, LoadingState } from "../../../shared/ui/states";
import { useApprovals } from "../../approvals/api";
import { ApprovalCard } from "../../approvals/approval-card";
import { sortPending } from "../../approvals/approval-model";
import { useExecutionEvents } from "../../executions/api";
import { useExecutionLive } from "../../executions/live-cache";
import { describeEvent } from "../../executions/timeline";
import { useWorkspaceActions } from "../actions";
import { heldResources } from "../model/activity";
import type { EnvironmentBlock } from "../model/types";

const STEP_TYPES: ReadonlySet<string> = new Set(["agent.message", "tool.requested", "tool.denied", "tool.executing", "tool.succeeded", "tool.failed", "tool.held", "approval.requested", "approval.decided", "resource.unavailable", "execution.error"]);
const LAST_STEPS = 5;

/** The last few steps of an execution in plain language (the same wording as the live monitor's timeline). */
export function lastSteps(events: readonly ExecutionEvent[], n = LAST_STEPS): Array<{ seq: number; title: string; detail?: string }> {
  return events
    .filter((e) => STEP_TYPES.has(e.type))
    .slice(-n)
    .flatMap((e) => {
      const d = describeEvent(e);
      return d ? [{ seq: e.seq, title: d.title, ...(d.detail ? { detail: d.detail } : {}) }] : [];
    });
}

function ExecutionSteps({ executionId, agentName, block }: { executionId: string; agentName: string; block: EnvironmentBlock }) {
  useExecutionLive(executionId);
  const events = useExecutionEvents(executionId);
  if (events.isPending) return <LoadingState label="Loading steps…" />;
  if (events.isError) return <ErrorState error={events.error} onRetry={() => void events.refetch()} />;
  const held = heldResources(events.data).map((id) => block.ports.find((p) => p.resourceId === id)?.name).filter((n): n is string => n !== undefined);
  const steps = lastSteps(events.data);
  return (
    <li className="nx-card flex flex-col gap-2 p-3" data-testid="machine-execution" data-execution={executionId}>
      <p className="text-sm font-medium" data-testid="machine-using">
        {agentName} is using {held.length > 0 ? held.join(", ") : block.name}
      </p>
      {steps.length === 0 ? (
        <p className="text-sm text-[var(--nx-ink-2)]">No steps yet.</p>
      ) : (
        <ol className="flex flex-col gap-1 text-sm" aria-label={`Latest steps of ${agentName}`} data-testid="machine-steps">
          {steps.map((s) => (
            <li key={s.seq}>
              <span className="font-medium">{s.title}</span>
              {s.detail ? <span className="text-[var(--nx-ink-2)]"> — {s.detail.slice(0, 140)}</span> : null}
            </li>
          ))}
        </ol>
      )}
      <Link to="/executions/$executionId" params={{ executionId }} className="text-sm underline">
        Open live monitor
      </Link>
    </li>
  );
}

/** Who is working on this machine right now, their latest steps, and the approvals waiting on its resources (FR-043). */
export function MachineActivity({ block, activeExecutions }: { block: EnvironmentBlock; activeExecutions: ReadonlyArray<{ id: string; agentName: string }> }) {
  const { stale } = useWorkspaceActions();
  const pending = useApprovals({ status: "pending" });
  const ports = new Set(block.ports.map((p) => p.resourceId));
  const waiting = sortPending((pending.data ?? []).filter((a) => a.resource !== null && ports.has(a.resource.id)));
  return (
    <>
      {activeExecutions.length === 0 ? (
        <p className="text-sm text-[var(--nx-ink-2)]" data-testid="machine-idle">No agent is using this machine right now.</p>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Agents working here">
          {activeExecutions.map((e) => (
            <ExecutionSteps key={e.id} executionId={e.id} agentName={e.agentName} block={block} />
          ))}
        </ul>
      )}
      <section aria-label="Waiting for you" className="flex flex-col gap-2" data-testid="machine-waiting">
        <h3 className="text-sm font-medium">Waiting for you</h3>
        {stale ? <p className="text-sm text-[var(--nx-status-attention-ink)]" role="status">Out of date — reconnecting. Deciding is paused.</p> : null}
        {waiting.length === 0 ? (
          <p className="text-sm text-[var(--nx-ink-2)]">Nothing is waiting for you on this machine.</p>
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Pending approvals on this machine">
            {waiting.map((a) => (
              <ApprovalCard key={a.id} approval={a} highlight disabled={stale} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
