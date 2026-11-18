import { Button } from "@heroui/react";
import type { AgentSummary } from "@nexus/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState, PageLayout, QueryState } from "../../shared/ui/states";
import { RunTaskDialog } from "../executions/run-task-dialog";
import { DeleteDialog, DisableDialog, EditDialog } from "./dialogs";
import { GrantDialog, type EditableGrant } from "../permissions/grant-dialog";
import { AccessView } from "./access-view";
import { useAgents, useEnableAgent } from "./api";
import { StatusMark } from "../../shared/ui/status-mark";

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
        empty={{ companion: "agents", title: "No agents yet", description: "Create an agent, choose its model and tools, then run a task.", action: <Button onPress={() => { setCreating(true); }}>Create agent</Button> }}
        loadingLabel="Loading agents…"
      >
        {(items) => (
          <ul className="flex flex-col gap-3" aria-label="Agents">
            {items.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 nx-card p-4" data-testid="agent-row">
                <div>
                  <p className="font-medium">{a.name}</p>
                  <p className="text-sm text-[var(--nx-ink-2)]">{a.description || "No description"} · {a.providerLabel ?? "no provider"}{a.modelId ? ` · ${a.modelId}` : ""}</p>
                  {a.statusReasons.length > 0 ? <p className="text-sm text-[var(--nx-status-attention-ink)]">{a.statusReasons.join("; ")}</p> : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusMark domain="agent" value={a.status} />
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
