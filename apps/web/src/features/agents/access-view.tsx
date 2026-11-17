import { Button } from "@heroui/react";
import type { AgentAccess } from "@nexus/contracts";
import { Chip } from "../../shared/ui/dialog";
import { QueryState } from "../../shared/ui/states";
import type { EditableGrant } from "../permissions/grant-dialog";
import { capabilityRows, describeRestrictions } from "../permissions/grant-model";
import { RevokeButton } from "../permissions/revoke-button";
import { useAgentAccess } from "./api";

const KIND_LABEL = { global: "Works anywhere", resource: "Needs a grant on a resource", mcp: "Needs a grant on the integration" } as const;

/** Pure view of one agent's access: tools, authorized resources and granted capabilities together; global vs resource tools stay distinct (FR-039). */
export function AccessSummary({ access, onGrant, onEdit }: { access: AgentAccess; onGrant: () => void; onEdit: (g: EditableGrant) => void }) {
  const groups = (["global", "resource", "mcp"] as const).map((kind) => ({ kind, tools: access.tools.filter((t) => t.kind === kind) })).filter((g) => g.tools.length > 0);
  return (
    <div className="flex flex-col gap-5" data-testid="access-view">
      {access.warnings.length > 0 ? (
        <div role="alert" className="rounded-[var(--nx-radius-md)] border border-warning p-3 text-sm">
          <p className="font-medium">Heads up</p>
          <ul className="list-disc pl-5">{access.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      ) : null}

      <section aria-labelledby="access-resources">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 id="access-resources" className="text-base font-semibold">Resources this agent can use</h3>
          <Button size="sm" onPress={onGrant}>Give access to a resource</Button>
        </div>
        {access.resources.length === 0 ? (
          <p className="text-sm text-muted" data-testid="no-resources">No resource access. This agent can only use tools that work anywhere.</p>
        ) : (
          <ul className="flex flex-col gap-3" aria-label="Authorized resources">
            {access.resources.map((r) => {
              const rows = capabilityRows(r.resource.type, r.capabilities);
              const limits = describeRestrictions(r.grant.restrictions);
              return (
                <li key={r.grant.id} className="rounded-[var(--nx-radius-md)] border border-separator p-3" data-testid="access-resource">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-medium">{r.resource.name}</p>
                      <p className="text-sm text-muted">{r.resource.type}</p>
                    </div>
                    <Chip tone={r.resource.status === "available" ? "success" : "warning"}>{r.resource.status}</Chip>
                  </div>
                  <ul className="mt-2 flex flex-wrap gap-2" aria-label={`Granted capabilities on ${r.resource.name}`}>
                    {rows.map((c) => (
                      <li key={c.key}><Chip tone={c.access === "write" ? "warning" : "neutral"}>{c.label} · {c.access === "write" ? "changes things" : "read only"}</Chip></li>
                    ))}
                  </ul>
                  {limits ? <p className="mt-2 text-sm text-muted">Limits: {limits}</p> : null}
                  <p className="mt-2 text-sm text-muted">Usable tools: {r.toolsUsable.length > 0 ? r.toolsUsable.join(", ") : "none of its assigned tools"}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onPress={() => { onEdit({ id: r.grant.id, agentId: "", resourceId: r.resource.id, capabilities: r.capabilities, restrictions: r.grant.restrictions }); }}>Change</Button>
                    <RevokeButton grantId={r.grant.id} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="access-tools">
        <h3 id="access-tools" className="mb-2 text-base font-semibold">Tools</h3>
        {groups.map((g) => (
          <div key={g.kind} role="group" aria-label={KIND_LABEL[g.kind]} className="mb-3">
            <p className="text-xs font-medium uppercase text-muted">{KIND_LABEL[g.kind]}</p>
            <ul>
              {g.tools.map((t) => (
                <li key={t.key} className="flex flex-wrap items-center gap-2 py-1 text-sm" data-testid="access-tool" data-usable={t.usable ? "true" : "false"}>
                  <span className="font-mono">{t.key}</span>
                  <Chip tone={t.usable ? "success" : "warning"}>{t.usable ? "usable" : "not usable"}</Chip>
                  {!t.usable && t.reason ? <span className="text-muted">{t.reason}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
        {access.tools.length === 0 ? <p className="text-sm text-muted">No tools are assigned to this agent.</p> : null}
      </section>
    </div>
  );
}

export function AccessView({ agentId, onGrant, onEdit }: { agentId: string; onGrant: () => void; onEdit: (g: EditableGrant) => void }) {
  const access = useAgentAccess(agentId);
  return (
    <QueryState query={access} loadingLabel="Loading access…" isEmpty={() => false} empty={{ title: "" }}>
      {(a) => <AccessSummary access={a} onGrant={onGrant} onEdit={(g) => { onEdit({ ...g, agentId }); }} />}
    </QueryState>
  );
}

