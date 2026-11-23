import { Button } from "@heroui/react";
import type { ResourceDetail } from "@nexus/contracts";
import { Chip } from "../../shared/ui/dialog";
import { QueryState } from "../../shared/ui/states";
import type { EditableGrant } from "../permissions/grant-dialog";
import { capabilityRows, describeRestrictions } from "../permissions/grant-model";
import { RevokeButton } from "../permissions/revoke-button";
import { useResource, useUpdateResource } from "./api";
import { UsageNoteField } from "./usage-note-field";

/** Pure view: which agents can use this resource and with which capabilities (US3-AS5). */
export function ResourceAgents({ resource, onGrant, onEdit }: { resource: ResourceDetail; onGrant: () => void; onEdit: (g: EditableGrant) => void }) {
  return (
    <div className="flex flex-col gap-4" data-testid="resource-detail">
      <p className="text-sm text-[var(--nx-ink-2)]">
        {resource.type} · {resource.status}
        {resource.heldByUser ? " · you are controlling it" : ""}
      </p>
      <section aria-labelledby="resource-agents">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 id="resource-agents" className="text-base font-semibold">Agents with access</h3>
          <Button size="sm" onPress={onGrant}>Give an agent access</Button>
        </div>
        {resource.agents.length === 0 ? (
          <p className="text-sm text-[var(--nx-ink-2)]" data-testid="no-agents">No agent can use this resource.</p>
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Agents with access">
            {resource.agents.map((a) => {
              const rows = capabilityRows(resource.type, a.capabilities);
              const limits = describeRestrictions(a.restrictions);
              return (
                <li key={a.grantId} className="nx-card p-3" data-testid="resource-agent">
                  <p className="font-medium">{a.agent.name}</p>
                  <ul className="mt-2 flex flex-wrap gap-2" aria-label={`Capabilities of ${a.agent.name}`}>
                    {rows.map((c) => (
                      <li key={c.key}><Chip tone={c.access === "write" ? "warning" : "neutral"}>{c.label} · {c.access === "write" ? "changes things" : "read only"}</Chip></li>
                    ))}
                  </ul>
                  {limits ? <p className="mt-2 text-sm text-[var(--nx-ink-2)]">Limits: {limits}</p> : null}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onPress={() => { onEdit({ id: a.grantId, agentId: a.agent.id, resourceId: resource.id, capabilities: a.capabilities, restrictions: a.restrictions }); }}>Change</Button>
                    <RevokeButton grantId={a.grantId} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function ResourceNote({ resource }: { resource: ResourceDetail }) {
  const update = useUpdateResource();
  return <UsageNoteField value={resource.usageNote ?? null} isSaving={update.isPending} error={update.error} onSave={(note) => { update.mutate({ id: resource.id, body: { usageNote: note } }); }} />;
}

export function ResourceDetailView({ resourceId, onGrant, onEdit }: { resourceId: string; onGrant: () => void; onEdit: (g: EditableGrant) => void }) {
  const resource = useResource(resourceId);
  return (
    <QueryState query={resource} loadingLabel="Loading resource…" isEmpty={() => false} empty={{ title: "" }}>
      {(r) => (
        <div className="flex flex-col gap-4">
          <ResourceNote resource={r} />
          <ResourceAgents resource={r} onGrant={onGrant} onEdit={onEdit} />
        </div>
      )}
    </QueryState>
  );
}
