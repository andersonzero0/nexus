import { Button, FieldError, Input, Label, TextField } from "@heroui/react";
import { MANUAL_RESOURCE_TYPES, capabilitiesForType, type EnvironmentSummary, type LifecycleConfirmation, type ManualResourceCreate, type ManualResourceType, type ResourceSummary } from "@nexus/contracts";
import { useState } from "react";
import { ConfirmDialog } from "../environments/confirm-dialog";
import { parseConfirmation } from "../environments/model";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { useCreateManualResource, useDeleteResource, useUpdateResource } from "./api";

export interface ManualFormValues {
  type: ManualResourceType;
  name: string;
  environmentId: string;
  capabilities: readonly string[];
}

/** Validates the form and builds the request; every capability starts selected (what the type offers). */
export function buildManualBody(v: ManualFormValues): { body: ManualResourceCreate } | { errors: Partial<Record<"name" | "environmentId" | "capabilities", string>> } {
  const errors: Partial<Record<"name" | "environmentId" | "capabilities", string>> = {};
  const name = v.name.trim();
  if (!name) errors.name = "Name is required.";
  else if (name.length > 80) errors.name = "Name must be at most 80 characters.";
  if (!v.environmentId) errors.environmentId = "Choose the environment this resource belongs to.";
  const allowed = capabilitiesForType(v.type).map((c) => c.key);
  const caps = v.capabilities.filter((c) => allowed.includes(c));
  if (caps.length === 0) errors.capabilities = "Select at least one capability.";
  if (Object.keys(errors).length > 0) return { errors };
  return { body: { type: v.type, name, capabilities: caps, config: { environmentId: v.environmentId } } };
}

export const defaultCapabilities = (type: ManualResourceType): string[] => capabilitiesForType(type).map((c) => c.key);

const TYPE_LABEL: Record<ManualResourceType, string> = { terminal: "Terminal", filesystem: "Files" };
const selectClass = "nx-field p-2";

/**
 * Register (or edit) a manual resource: extra terminal or file access to one of your environments. In edit mode only the
 * name and the environment can change; the type and capabilities are fixed when it is registered.
 */
export function ManualResourceDialog({ open, existing, environments, onClose, onCreated }: { open: boolean; existing?: ResourceSummary | undefined; environments: readonly EnvironmentSummary[]; onClose: () => void; onCreated?: (resource: ResourceSummary) => void }) {
  const create = useCreateManualResource();
  const update = useUpdateResource();
  const mutation = existing ? update : create;
  const initial: ManualFormValues = existing
    ? { type: existing.type === "filesystem" ? "filesystem" : "terminal", name: existing.name, environmentId: existing.originId ?? "", capabilities: existing.capabilities }
    : { type: "terminal", name: "", environmentId: environments[0]?.id ?? "", capabilities: defaultCapabilities("terminal") };
  const [values, setValues] = useState<ManualFormValues | null>(null);
  const [errors, setErrors] = useState<Partial<Record<"name" | "environmentId" | "capabilities", string>>>({});
  const current = values ?? initial;
  const set = (patch: Partial<ManualFormValues>): void => { setValues({ ...current, ...patch }); };
  const close = (): void => {
    setValues(null);
    setErrors({});
    create.reset();
    update.reset();
    onClose();
  };
  return (
    <Dialog open={open} title={existing ? `Edit ${existing.name}` : "Register a resource"} onClose={close}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const result = buildManualBody(current);
          if ("errors" in result) {
            setErrors(result.errors);
            return;
          }
          setErrors({});
          if (existing) update.mutate({ id: existing.id, body: { name: result.body.name, config: result.body.config ?? {} } }, { onSuccess: close });
          else create.mutate(result.body, { onSuccess: (created) => { onCreated?.(created); close(); } });
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          Type
          <select className={selectClass} value={current.type} disabled={!!existing} onChange={(e) => { const type = e.target.value as ManualResourceType; set({ type, capabilities: defaultCapabilities(type) }); }}>
            {MANUAL_RESOURCE_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
        </label>
        <TextField isRequired isInvalid={!!errors.name} name="name" value={current.name} onChange={(v) => { set({ name: v }); }}>
          <Label>Name</Label>
          <Input placeholder="e.g. Build shell" />
          <FieldError>{errors.name}</FieldError>
        </TextField>
        <label className="flex flex-col gap-1 text-sm">
          Environment
          <select className={selectClass} value={current.environmentId} onChange={(e) => { set({ environmentId: e.target.value }); }}>
            {environments.length === 0 ? <option value="">No environments yet</option> : null}
            {environments.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          {errors.environmentId ? <span role="alert" className="border-l-4 border-[var(--nx-status-danger)] pl-2 text-[var(--nx-ink-1)]">{errors.environmentId}</span> : null}
        </label>
        <fieldset className="flex flex-col gap-1 text-sm" disabled={!!existing}>
          <legend className="mb-1">Capabilities</legend>
          {capabilitiesForType(current.type).map((c) => (
            <label key={c.key} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={current.capabilities.includes(c.key)}
                onChange={(e) => { set({ capabilities: e.target.checked ? [...current.capabilities, c.key] : current.capabilities.filter((x) => x !== c.key) }); }}
              />
              <span>{c.key} <span className="text-[var(--nx-ink-2)]">({c.access === "write" ? "changes things" : "read only"})</span></span>
            </label>
          ))}
          {errors.capabilities ? <span role="alert" className="border-l-4 border-[var(--nx-status-danger)] pl-2 text-[var(--nx-ink-1)]">{errors.capabilities}</span> : null}
        </fieldset>
        <p className="text-sm text-[var(--nx-ink-2)]">The resource follows its environment: it is available while the environment runs and is removed with it.</p>
        {mutation.isError ? <ErrorState error={mutation.error} title={existing ? "Could not save the resource" : "Could not register the resource"} /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Cancel</Button>
          <Button type="submit" isDisabled={mutation.isPending}>{existing ? "Save changes" : "Register"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Delete a manual resource; asks again with the running tasks when some have it in scope. */
export function DeleteResourceDialog({ resource, onClose }: { resource: ResourceSummary | null; onClose: () => void }) {
  const del = useDeleteResource();
  const [confirmation, setConfirmation] = useState<LifecycleConfirmation | undefined>(undefined);
  const close = (): void => {
    setConfirmation(undefined);
    del.reset();
    onClose();
  };
  const run = (): void => {
    if (!resource) return;
    del.mutate(confirmation ? { id: resource.id, confirmToken: confirmation.confirmToken } : { id: resource.id }, {
      onSuccess: close,
      onError: (e) => { setConfirmation(parseConfirmation(e)); },
    });
  };
  return (
    <ConfirmDialog
      open={resource !== null}
      action="delete"
      kind="resource"
      environmentName={resource?.name ?? ""}
      confirmation={confirmation}
      busy={del.isPending}
      error={del.isError && !parseConfirmation(del.error) ? del.error : undefined}
      onConfirm={run}
      onCancel={close}
    />
  );
}
