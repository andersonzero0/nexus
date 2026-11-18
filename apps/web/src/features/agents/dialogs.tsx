import { Button } from "@heroui/react";
import type { Agent, AgentSummary } from "@nexus/contracts";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { AgentForm } from "./agent-form";
import { MemoryPanel } from "./memory/memory-panel";
import { useAgent, useDeleteAgent, useDisableAgent } from "./api";

export function EditDialog({ agentId, creating, onClose, onCreated }: { agentId: string | null; creating: boolean; onClose: () => void; onCreated?: (agent: Agent) => void }) {
  const agent = useAgent(agentId);
  return (
    <Dialog open={creating || !!agentId} title={creating ? "Create agent" : "Edit agent"} onClose={onClose}>
      {agentId && agent.isPending ? <p role="status">Loading…</p> : agentId && agent.isError ? <ErrorState error={agent.error} /> : <AgentForm agent={agentId ? agent.data : undefined} onDone={onClose} {...(onCreated ? { onSaved: onCreated } : {})} />}
      {agentId && agent.data?.memoryMode === "persistent" ? <MemoryPanel agentId={agentId} /> : null}
    </Dialog>
  );
}

export function DisableDialog({ agent, onClose }: { agent: AgentSummary | null; onClose: () => void }) {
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

export function DeleteDialog({ agent, onClose }: { agent: AgentSummary | null; onClose: () => void }) {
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

