import { Button } from "@heroui/react";
import type { ResourceSummary } from "@nexus/contracts";
import { useMemo, useState } from "react";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { useAgents } from "../agents/api";
import { useResources } from "../resources/api";
import { useCreateGrant, usePatchGrant, useRevokeGrant } from "./api";
import { GrantFields } from "./grant-form";
import { capabilityRows, emptyRestrictionForm, restrictionsFromForm, restrictionsToForm, type RestrictionForm } from "./grant-model";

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

const inputCls = "nx-field px-2 py-1 text-sm";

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

      {target ? <GrantFields type={target.type} exposed={target.capabilities} caps={caps} onToggle={toggle} form={form} onForm={setForm} /> : null}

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
