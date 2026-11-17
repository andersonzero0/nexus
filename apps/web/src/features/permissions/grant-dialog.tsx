import { Button } from "@heroui/react";
import type { ResourceSummary } from "@nexus/contracts";
import { useMemo, useState } from "react";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { useAgents } from "../agents/api";
import { useResources } from "../resources/api";
import { useCreateGrant, usePatchGrant, useRevokeGrant } from "./api";
import { approvalsAvailable, capabilityRows, emptyRestrictionForm, restrictionFieldsFor, restrictionsFromForm, restrictionsToForm, type RestrictionForm } from "./grant-model";

/** An active grant being edited. */
export interface EditableGrant {
  readonly id: string;
  readonly agentId: string;
  readonly resourceId: string;
  readonly capabilities: readonly string[];
  readonly restrictions: Readonly<Record<string, unknown>> | null;
}

export interface GrantDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Granting from an agent's access view: the agent is fixed, the user picks the resource. */
  readonly agentId?: string;
  /** Granting from a resource's view: the resource is fixed, the user picks the agent. */
  readonly resourceId?: string;
  readonly existing?: EditableGrant;
}

const inputCls = "rounded-[var(--nx-radius-sm)] border border-separator bg-background px-2 py-1 text-sm";

function GrantForm({ agentId, resourceId, existing, onClose }: Omit<GrantDialogProps, "open">) {
  const agents = useAgents();
  const resources = useResources();
  const create = useCreateGrant();
  const patch = usePatchGrant();
  const revoke = useRevokeGrant();
  const [agent, setAgent] = useState(existing?.agentId ?? agentId ?? "");
  const [resource, setResource] = useState(existing?.resourceId ?? resourceId ?? "");
  const [caps, setCaps] = useState<ReadonlySet<string>>(new Set(existing?.capabilities ?? []));
  const [form, setForm] = useState<RestrictionForm>(existing ? restrictionsToForm(existing.restrictions) : emptyRestrictionForm());

  const target: ResourceSummary | undefined = (resources.data ?? []).find((r) => r.id === resource);
  const rows = useMemo(() => (target ? capabilityRows(target.type, target.capabilities) : []), [target]);
  const fields = target ? restrictionFieldsFor(target.type) : [];
  const busy = create.isPending || patch.isPending || revoke.isPending;
  const error = (create.error ?? patch.error ?? revoke.error) as unknown;
  const canSave = agent !== "" && target !== undefined && caps.size > 0 && !busy;

  const toggle = (key: string): void => {
    setCaps((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const pickResource = (id: string): void => {
    setResource(id);
    setCaps(new Set()); // another resource exposes other capabilities
    setForm(emptyRestrictionForm());
  };
  const save = (): void => {
    if (!target) return;
    const restrictions = restrictionsFromForm(target.type, form);
    const capabilities = rows.map((r) => r.key).filter((k) => caps.has(k));
    if (existing) patch.mutate({ id: existing.id, body: { capabilities, restrictions: restrictions ?? {} } }, { onSuccess: onClose });
    else create.mutate({ agentId: agent, targetKind: "resource", resourceId: resource, capabilities, ...(restrictions ? { restrictions } : {}) }, { onSuccess: onClose });
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (canSave) save(); }} className="flex flex-col gap-4" aria-label="Grant access">
      <div className="grid gap-4 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          Agent
          <select className={inputCls} value={agent} disabled={existing !== undefined || agentId !== undefined} onChange={(e) => { setAgent(e.target.value); }}>
            <option value="">— choose an agent —</option>
            {(agents.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Resource
          <select className={inputCls} value={resource} disabled={existing !== undefined || resourceId !== undefined} onChange={(e) => { pickResource(e.target.value); }}>
            <option value="">— choose a resource —</option>
            {(resources.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name} ({r.type})</option>)}
          </select>
        </label>
      </div>

      {target ? (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">What can the agent do with it?</legend>
          <p className="text-xs text-muted">Nothing is allowed unless you tick it. You can change or revoke this at any time; running tasks follow the change on their next action.</p>
          {rows.map((r) => (
            <label key={r.key} className="flex flex-wrap items-center gap-2 py-1 text-sm" data-capability={r.key}>
              <input type="checkbox" checked={caps.has(r.key)} onChange={() => { toggle(r.key); }} />
              <span>{r.label}</span>
              <span className="font-mono text-xs text-muted">{r.key}</span>
              <Chip tone={r.access === "write" ? "warning" : "neutral"}>{r.access === "write" ? "Changes things" : "Read only"}</Chip>
              {r.sensitivity === "high" ? <Chip tone="danger">High sensitivity</Chip> : r.sensitivity === "medium" ? <Chip tone="warning">Medium sensitivity</Chip> : null}
              {r.asksApproval ? <Chip tone="warning">{approvalsAvailable() ? "Asks for your approval" : "Needs approval (not available: refused)"}</Chip> : null}
            </label>
          ))}
          {rows.length === 0 ? <p className="text-sm text-muted">This resource exposes nothing that can be granted yet.</p> : null}
        </fieldset>
      ) : null}

      {fields.length > 0 ? (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">Limits (optional)</legend>
          {fields.includes("urlAllow") ? (
            <label className="flex flex-col gap-1 text-sm">
              Only these sites <span className="text-xs text-muted">One per line: example.com, *.example.com. Empty = any public site.</span>
              <textarea rows={2} className={inputCls} value={form.urlAllow} onChange={(e) => { setForm({ ...form, urlAllow: e.target.value }); }} />
            </label>
          ) : null}
          {fields.includes("urlDeny") ? (
            <label className="flex flex-col gap-1 text-sm">
              Never these sites <span className="text-xs text-muted">Wins over “only these sites”.</span>
              <textarea rows={2} className={inputCls} value={form.urlDeny} onChange={(e) => { setForm({ ...form, urlDeny: e.target.value }); }} />
            </label>
          ) : null}
          {fields.includes("allowInternal") ? (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={form.allowInternal} onChange={(e) => { setForm({ ...form, allowInternal: e.target.checked }); }} />
              <span>Allow addresses inside my network (localhost, 192.168.x.x…). Leave off unless you need it.</span>
            </label>
          ) : null}
          {fields.includes("paths") ? (
            <label className="flex flex-col gap-1 text-sm">
              Only these folders <span className="text-xs text-muted">One per line, relative to the root (docs, src/app). Empty = the whole root.</span>
              <textarea rows={2} className={inputCls} value={form.paths} onChange={(e) => { setForm({ ...form, paths: e.target.value }); }} />
            </label>
          ) : null}
          {fields.includes("commands") ? (
            <label className="flex flex-col gap-1 text-sm">
              Only these commands <span className="text-xs text-muted">One per line: <code>git</code> or <code>git :: status|log</code> (arguments pattern). Empty = any allowed command.</span>
              <textarea rows={3} className={inputCls} value={form.commands} onChange={(e) => { setForm({ ...form, commands: e.target.value }); }} />
            </label>
          ) : null}
        </fieldset>
      ) : null}

      {error ? <ErrorState error={error} title="Could not save access" /> : null}
      <div className="flex flex-wrap justify-between gap-2">
        {existing ? (
          <Button variant="danger-soft" isDisabled={busy} onPress={() => { revoke.mutate(existing.id, { onSuccess: onClose }); }}>Revoke all access</Button>
        ) : <span />}
        <div className="flex gap-2">
          <Button variant="secondary" onPress={onClose}>Cancel</Button>
          <Button type="submit" isDisabled={!canSave}>{existing ? "Save changes" : "Grant access"}</Button>
        </div>
      </div>
    </form>
  );
}

/** Grant, change or revoke what one agent may do with one resource (FR-034, FR-039). */
export function GrantDialog({ open, onClose, ...rest }: GrantDialogProps) {
  return (
    <Dialog open={open} onClose={onClose} wide title={rest.existing ? "Change access" : "Give an agent access"}>
      <GrantForm {...rest} onClose={onClose} />
    </Dialog>
  );
}
