import { Button } from "@heroui/react";
import type { AgentSummary, ExecutionSummary } from "@nexus/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { RunTaskDialog } from "../executions/run-task-dialog";

/**
 * Four one-step actions (FR-061): create an agent, run a task, open the live monitor of a running task, review approvals.
 * Each is disabled with a reason, never hidden, when it cannot work yet.
 */
export function QuickActions({ agents, active, pendingCount, onCreateAgent }: { agents: readonly AgentSummary[]; active: readonly ExecutionSummary[]; pendingCount: number; onCreateAgent: () => void }) {
  const navigate = useNavigate();
  const enabled = agents.filter((a) => a.status === "enabled");
  const [agentId, setAgentId] = useState("");
  const [running, setRunning] = useState<AgentSummary | null>(null);
  const chosen = enabled.find((a) => a.id === agentId) ?? enabled[0] ?? null;
  const firstActive = active[0];
  return (
    <section aria-label="Quick actions" className="flex flex-col gap-2" data-testid="quick-actions">
      <div className="flex flex-wrap items-end gap-2">
        <Button size="sm" variant="primary" onPress={onCreateAgent}>Create an agent</Button>
        {enabled.length > 0 ? (
          <>
            <label className="flex flex-col gap-0.5 text-xs">
              Agent for the task
              <select className="nx-field px-2 py-1 text-sm" value={chosen?.id ?? ""} onChange={(e) => { setAgentId(e.target.value); }}>
                {enabled.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
              </select>
            </label>
            <Button size="sm" variant="secondary" onPress={() => { setRunning(chosen); }}>Run a task</Button>
          </>
        ) : (
          <span className="text-sm text-[var(--nx-ink-2)]" data-testid="run-disabled-reason">To run a task, first create an agent that is ready to use.</span>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {firstActive ? (
          <Link to="/executions/$executionId" params={{ executionId: firstActive.id }} className="nx-toolbar-link" data-testid="open-active-monitor">Open the live view of {firstActive.agent.name}</Link>
        ) : (
          <span className="text-sm text-[var(--nx-ink-2)]">No task is running, so there is no live view to open.</span>
        )}
        <Link to="/approvals" className="nx-toolbar-link" data-testid="review-approvals">{pendingCount > 0 ? `Review ${String(pendingCount)} waiting ${pendingCount === 1 ? "approval" : "approvals"}` : "Review approvals"}</Link>
      </div>
      <RunTaskDialog agent={running} onClose={() => { setRunning(null); }} onSubmitted={(id) => { setRunning(null); void navigate({ to: "/executions/$executionId", params: { executionId: id } }); }} />
    </section>
  );
}
