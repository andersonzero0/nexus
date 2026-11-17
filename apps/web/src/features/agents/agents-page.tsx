import { Button } from "@heroui/react";
import type { AgentSummary } from "@nexus/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { ErrorState, PageLayout, QueryState } from "../../shared/ui/states";
import { RunTaskDialog } from "../executions/run-task-dialog";
import { AgentForm } from "./agent-form";
import { MemoryPanel } from "./memory/memory-panel";
import { GrantDialog, type EditableGrant } from "../permissions/grant-dialog";
import { AccessView } from "./access-view";
import { useAgent, useAgents, useDeleteAgent, useDisableAgent, useEnableAgent } from "./api";

const TONE = { enabled: "success", disabled: "neutral", misconfigured: "warning" } as const;

function EditDialog({ agentId, creating, onClose }: { agentId: string | null; creating: boolean; onClose: () => void }) {
  const agent = useAgent(agentId);
  return (
    <Dialog open={creating || !!agentId} title={creating ? "Create agent" : "Edit agent"} onClose={onClose}>
      {agentId && agent.isPending ? <p role="status">Loading…</p> : agentId && agent.isError ? <ErrorState error={agent.error} /> : <AgentForm agent={agentId ? agent.data : undefined} onDone={onClose} />}
      {agentId && agent.data?.memoryMode === "persistent" ? <MemoryPanel agentId={agentId} /> : null}
    </Dialog>
  );
}

function DisableDialog({ agent, onClose }: { agent: AgentSummary | null; onClose: () => void }) {
  const disable = useDisableAgent();
  return (
    <Dialog open={!!agent} title={`Disable “${agent?.name ?? ""}”?`} onClose={onClose}>
      <p className="mb-4 text-sm">What should happen to executions of this agent that are already running?</p>
      {disable.isError ? <ErrorState error={disable.error} /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onPress={onClose}>Keep enabled</Button>
        {(["let_finish", "cancel"] as const).map((choice) => (
          <Button key={choice} variant={choice === "cancel" ? "danger" : "primary"} isDisabled={disable.isPending}
            onPress={() => { if (agent) disable.mutate({ id: agent.id, body: { runningExecutions: choice } }, { onSuccess: onClose }); }}>
            {choice === "cancel" ? "Disable and cancel running" : "Disable, let running finish"}
          </Button>
        ))}
      </div>
    </Dialog>
  );
}

function DeleteDialog({ agent, onClose }: { agent: AgentSummary | null; onClose: () => void }) {
  const del = useDeleteAgent();
  return (
    <Dialog open={!!agent} title={`Delete “${agent?.name ?? ""}”?`} onClose={onClose}>
      <p className="mb-4 text-sm">The agent is removed. Its execution history is kept unless you choose to delete it too.</p>
      {del.isError ? <ErrorState error={del.error} /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onPress={onClose}>Cancel</Button>
        {([false, true] as const).map((deleteHistory) => (
          <Button key={String(deleteHistory)} variant="danger" isDisabled={del.isPending}
            onPress={() => { if (agent) del.mutate({ id: agent.id, deleteHistory }, { onSuccess: onClose }); }}>
            {deleteHistory ? "Delete agent and history" : "Delete agent, keep history"}
          </Button>
        ))}
      </div>
    </Dialog>
  );
}

export function AgentsPage() {
  const agents = useAgents();
  const enable = useEnableAgent();
  const navigate = useNavigate();
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [running, setRunning] = useState<AgentSummary | null>(null);
  const [disabling, setDisabling] = useState<AgentSummary | null>(null);
  const [deleting, setDeleting] = useState<AgentSummary | null>(null);
  const [accessFor, setAccessFor] = useState<AgentSummary | null>(null);
  const [grant, setGrant] = useState<{ existing?: EditableGrant } | null>(null);
  return (
    <PageLayout title="Agents" description="Configure what each agent can do, then give it a task." actions={<Button onPress={() => { setCreating(true); }}>Create agent</Button>}>
      <QueryState
        query={agents}
        isEmpty={(items) => items.length === 0}
        empty={{ title: "No agents yet", description: "Create an agent, choose its model and tools, then run a task.", action: <Button onPress={() => { setCreating(true); }}>Create agent</Button> }}
        loadingLabel="Loading agents…"
      >
        {(items) => (
          <ul className="flex flex-col gap-3" aria-label="Agents">
            {items.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-md)] border border-separator p-4" data-testid="agent-row">
                <div>
                  <p className="font-medium">{a.name}</p>
                  <p className="text-sm text-muted">{a.description || "No description"} · {a.providerLabel ?? "no provider"}{a.modelId ? ` · ${a.modelId}` : ""}</p>
                  {a.statusReasons.length > 0 ? <p className="text-sm text-warning">{a.statusReasons.join("; ")}</p> : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Chip tone={TONE[a.status]}>{a.status}</Chip>
                  <Button size="sm" isDisabled={a.status !== "enabled"} onPress={() => { setRunning(a); }}>Run task</Button>
                  <Button size="sm" variant="secondary" onPress={() => { setEditing(a.id); }}>Edit</Button>
                  <Button size="sm" variant="secondary" onPress={() => { setAccessFor(a); }}>Access</Button>
                  {a.enabled ? (
                    <Button size="sm" variant="secondary" onPress={() => { setDisabling(a); }}>Disable</Button>
                  ) : (
                    <Button size="sm" variant="secondary" isDisabled={enable.isPending} onPress={() => { enable.mutate(a.id); }}>Enable</Button>
                  )}
                  <Button size="sm" variant="danger-soft" onPress={() => { setDeleting(a); }}>Delete</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </QueryState>
      {enable.isError ? <ErrorState error={enable.error} title="Could not enable agent" /> : null}
      <EditDialog agentId={editing} creating={creating} onClose={() => { setEditing(null); setCreating(false); }} />
      <RunTaskDialog agent={running} onClose={() => { setRunning(null); }} onSubmitted={(executionId) => { setRunning(null); void navigate({ to: "/executions/$executionId", params: { executionId } }); }} />
      <Dialog open={!!accessFor} wide title={`What “${accessFor?.name ?? ""}” can access`} onClose={() => { setAccessFor(null); setGrant(null); }}>
        {accessFor ? <AccessView agentId={accessFor.id} onGrant={() => { setGrant({}); }} onEdit={(existing) => { setGrant({ existing }); }} /> : null}
        <div className="mt-4 flex justify-end"><Button variant="secondary" onPress={() => { setAccessFor(null); setGrant(null); }}>Close</Button></div>
      </Dialog>
      <GrantDialog open={grant !== null && accessFor !== null} agentId={accessFor?.id ?? ""} {...(grant?.existing ? { existing: grant.existing } : {})} onClose={() => { setGrant(null); }} />
      <DisableDialog agent={disabling} onClose={() => { setDisabling(null); }} />
      <DeleteDialog agent={deleting} onClose={() => { setDeleting(null); }} />
    </PageLayout>
  );
}
