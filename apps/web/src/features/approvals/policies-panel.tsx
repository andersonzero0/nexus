import { Button } from "@heroui/react";
import { CAPABILITY_CATALOG, getCapability, type ApprovalPolicy, type CapabilityDefinition, type ResourceSummary } from "@nexus/contracts";
import { useState } from "react";
import { Chip } from "../../shared/ui/dialog";
import { ErrorState, QueryState } from "../../shared/ui/states";
import { useResources } from "../resources/api";
import { EXPIRY_CHOICES, describePolicy } from "./approval-model";
import { useApprovalPolicies, useCreatePolicy, useDeletePolicy, usePatchPolicy } from "./api";

const inputCls = "rounded-[var(--nx-radius-sm)] border border-separator bg-background px-2 py-1 text-sm";
const expiryValue = (v: number | null): string => (v === null ? "never" : String(v));
const parseExpiry = (v: string): number | null => (v === "never" ? null : Number(v));

function targetLabel(p: ApprovalPolicy, resources: readonly ResourceSummary[]): string {
  if (p.resourceId) return resources.find((r) => r.id === p.resourceId)?.name ?? "A specific resource";
  return `All ${(p.resourceType ?? "").replaceAll("_", " ")} resources`;
}

function PolicyRow({ policy, resources }: { policy: ApprovalPolicy; resources: readonly ResourceSummary[] }) {
  const patch = usePatchPolicy();
  const remove = useDeletePolicy();
  const busy = patch.isPending || remove.isPending;
  return (
    <li className="flex flex-col gap-2 rounded-[var(--nx-radius-md)] border border-separator p-3" data-testid="policy-row" data-capability={policy.capabilityKey}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-medium"><code className="font-mono text-sm">{policy.capabilityKey}</code> <span className="text-muted">· {targetLabel(policy, resources)}</span></p>
          <p className="text-sm text-muted">{describePolicy(policy)}</p>
        </div>
        {policy.isDefault ? <Chip>Built-in</Chip> : <Chip tone="neutral">Custom</Chip>}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          When the agent does this
          <select aria-label={`Approval for ${policy.capabilityKey}`} className={inputCls} disabled={busy} value={policy.requiresApproval ? "ask" : "run"} onChange={(e) => { patch.mutate({ id: policy.id, body: { requiresApproval: e.target.value === "ask" } }); }}>
            <option value="ask">Ask me first</option>
            <option value="run">Run without asking</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Unanswered request
          <select aria-label={`Expiry for ${policy.capabilityKey}`} className={inputCls} disabled={busy || !policy.requiresApproval} value={expiryValue(policy.expiryS)} onChange={(e) => { patch.mutate({ id: policy.id, body: { expiryS: parseExpiry(e.target.value) } }); }}>
            {EXPIRY_CHOICES.map((c) => <option key={expiryValue(c.value)} value={expiryValue(c.value)}>{c.value === null ? "Waits until I answer" : `Counts as rejected after ${c.label}`}</option>)}
            {policy.expiryS !== null && !EXPIRY_CHOICES.some((c) => c.value === policy.expiryS) ? <option value={String(policy.expiryS)}>{`Counts as rejected after ${String(policy.expiryS)} s`}</option> : null}
          </select>
        </label>
        <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => { remove.mutate(policy.id); }}>{policy.isDefault ? "Reset to default" : "Remove"}</Button>
      </div>
      {patch.isError ? <ErrorState error={patch.error} title="Could not change the policy" /> : null}
      {remove.isError ? <ErrorState error={remove.error} title="Could not remove the policy" /> : null}
    </li>
  );
}

function NewPolicy({ resources, onDone }: { resources: readonly ResourceSummary[]; onDone: () => void }) {
  const create = useCreatePolicy();
  const [capability, setCapability] = useState("");
  const [target, setTarget] = useState("type");
  const [ask, setAsk] = useState(true);
  const [expiry, setExpiry] = useState("never");
  const cap = capability ? getCapability(capability) : undefined;
  const candidates = cap ? resources.filter((r) => r.type === cap.resourceType) : [];
  const save = (): void => {
    if (!cap) return;
    create.mutate(
      { capabilityKey: cap.key, requiresApproval: ask, expiryS: ask ? parseExpiry(expiry) : null, ...(target === "type" ? { resourceType: cap.resourceType } : { resourceId: target }) },
      { onSuccess: onDone },
    );
  };
  return (
    <form className="flex flex-col gap-3 rounded-[var(--nx-radius-md)] border border-separator p-3" aria-label="New approval policy" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          Capability
          <select aria-label="Capability" className={inputCls} value={capability} onChange={(e) => { setCapability(e.target.value); setTarget("type"); }}>
            <option value="">— choose —</option>
            {(CAPABILITY_CATALOG as readonly CapabilityDefinition[]).map((c) => <option key={c.key} value={c.key}>{c.key}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Applies to
          <select aria-label="Applies to" className={inputCls} value={target} disabled={!cap} onChange={(e) => { setTarget(e.target.value); }}>
            <option value="type">{cap ? `All ${cap.resourceType.replaceAll("_", " ")} resources` : "Choose a capability first"}</option>
            {candidates.map((r) => <option key={r.id} value={r.id}>Only {r.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          When the agent does this
          <select aria-label="When the agent does this" className={inputCls} value={ask ? "ask" : "run"} onChange={(e) => { setAsk(e.target.value === "ask"); }}>
            <option value="ask">Ask me first</option>
            <option value="run">Run without asking</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Unanswered request
          <select aria-label="Unanswered request" className={inputCls} value={expiry} disabled={!ask} onChange={(e) => { setExpiry(e.target.value); }}>
            {EXPIRY_CHOICES.map((c) => <option key={expiryValue(c.value)} value={expiryValue(c.value)}>{c.value === null ? "Waits until I answer" : `Counts as rejected after ${c.label}`}</option>)}
          </select>
        </label>
      </div>
      {create.isError ? <ErrorState error={create.error} title="Could not add the policy" /> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" isDisabled={!cap || create.isPending}>Add policy</Button>
        <Button size="sm" variant="secondary" onPress={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

/** Per-resource-type / per-resource approval settings with expiry (FR-040, FR-043). A resource-specific policy wins over a type-wide one. */
export function PoliciesPanel() {
  const policies = useApprovalPolicies();
  const resources = useResources();
  const [adding, setAdding] = useState(false);
  return (
    <section aria-label="Approval policies" className="flex flex-col gap-3" data-testid="policies-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Approval settings</h2>
          <p className="text-sm text-muted">Choose which actions need your OK. A setting for one resource overrides the setting for its whole type. An unanswered request is always treated as a rejection, never as an approval.</p>
        </div>
        {adding ? null : <Button size="sm" variant="secondary" onPress={() => { setAdding(true); }}>Add a setting</Button>}
      </div>
      {adding ? <NewPolicy resources={resources.data ?? []} onDone={() => { setAdding(false); }} /> : null}
      <QueryState query={policies} isEmpty={(items) => items.length === 0} empty={{ title: "No settings", description: "Built-in defaults apply." }} loadingLabel="Loading approval settings…">
        {(items) => (
          <ul className="flex flex-col gap-2" aria-label="Policies">
            {items.map((p) => <PolicyRow key={p.id} policy={p} resources={resources.data ?? []} />)}
          </ul>
        )}
      </QueryState>
    </section>
  );
}
