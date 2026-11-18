import type { ApprovalPolicy, ResourceSummary } from "@nexus/contracts";
import { ErrorState } from "../../../shared/ui/states";
import { EXPIRY_CHOICES } from "../../approvals/approval-model";
import { useApprovalPolicies, useCreatePolicy, useDeletePolicy, usePatchPolicy } from "../../approvals/api";
import { capabilityRows } from "../../permissions/grant-model";
import { effectiveApproval } from "./approval-settings-model";

const expiryValue = (v: number | null): string => (v === null ? "never" : String(v));
const parseExpiry = (v: string): number | null => (v === "never" ? null : Number(v));

function CapabilityRow({ resource, capabilityKey, label, policies }: { resource: ResourceSummary; capabilityKey: string; label: string; policies: readonly ApprovalPolicy[] }) {
  const create = useCreatePolicy();
  const patch = usePatchPolicy();
  const remove = useDeletePolicy();
  const eff = effectiveApproval(policies, resource, capabilityKey);
  const busy = create.isPending || patch.isPending || remove.isPending;
  const error = create.error ?? patch.error ?? remove.error;
  // resource-specific write: PATCH the override when there is one, otherwise create it (same wording and rules as /approvals)
  const set = (change: { requiresApproval?: boolean; expiryS?: number | null }): void => {
    if (eff.override) patch.mutate({ id: eff.override.id, body: change });
    else create.mutate({ resourceId: resource.id, capabilityKey, requiresApproval: change.requiresApproval ?? eff.requiresApproval, ...(change.expiryS !== undefined ? { expiryS: change.expiryS } : { expiryS: eff.expiryS }) });
  };
  return (
    <li className="nx-card flex flex-col gap-2 p-3" data-testid="approval-setting" data-capability={capabilityKey}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            role="switch"
            checked={eff.requiresApproval}
            disabled={busy}
            aria-label={`${label}: asks for approval`}
            onChange={(e) => {
              set({ requiresApproval: e.target.checked });
            }}
          />
          {label}
        </label>
        <span className="text-xs text-[var(--nx-ink-2)]">{eff.requiresApproval ? "Asks for approval" : "Runs without asking"}{eff.override ? " · set for this resource" : ""}</span>
      </div>
      {eff.requiresApproval ? (
        <label className="flex flex-col gap-1 text-xs">
          Unanswered request
          <select
            className="nx-field px-2 py-1 text-sm"
            aria-label={`Expiry for ${label}`}
            disabled={busy}
            value={expiryValue(eff.expiryS)}
            onChange={(e) => {
              set({ expiryS: parseExpiry(e.target.value) });
            }}
          >
            {EXPIRY_CHOICES.map((c) => (
              <option key={expiryValue(c.value)} value={expiryValue(c.value)}>
                {c.value === null ? "Waits until I answer" : `Counts as rejected after ${c.label}`}
              </option>
            ))}
            {eff.expiryS !== null && !EXPIRY_CHOICES.some((c) => c.value === eff.expiryS) ? <option value={String(eff.expiryS)}>{`Counts as rejected after ${String(eff.expiryS)} s`}</option> : null}
          </select>
        </label>
      ) : null}
      {eff.override ? (
        <div>
          <button type="button" className="text-sm underline" disabled={busy} onClick={() => { remove.mutate((eff.override as ApprovalPolicy).id); }}>
            Reset to the default
          </button>
        </div>
      ) : null}
      {error ? <ErrorState error={error} title="Could not change the setting" /> : null}
    </li>
  );
}

/**
 * Per-resource approval settings (FR-052): each capability the resource offers, with an "Asks for approval" switch and an expiry.
 * Backed by resource-specific `/approval-policies`; the same policies the Approvals page lists.
 */
export function ApprovalSettings({ resource }: { resource: ResourceSummary }) {
  const policies = useApprovalPolicies();
  const rows = capabilityRows(resource.type, resource.capabilities);
  if (policies.isPending) return <p role="status" className="text-sm">Loading approval settings…</p>;
  if (policies.isError) return <ErrorState error={policies.error} onRetry={() => void policies.refetch()} />;
  if (rows.length === 0) return <p className="text-sm text-[var(--nx-ink-2)]">Nothing here needs approval settings.</p>;
  return (
    <section aria-label={`Approval settings for ${resource.name}`} className="flex flex-col gap-2">
      <h4 className="text-sm font-medium">{resource.name}</h4>
      <ul className="flex flex-col gap-2" aria-label="Capabilities">
        {rows.map((r) => (
          <CapabilityRow key={r.key} resource={resource} capabilityKey={r.key} label={r.label} policies={policies.data} />
        ))}
      </ul>
    </section>
  );
}
