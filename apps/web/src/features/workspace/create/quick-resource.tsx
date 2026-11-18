import { Button } from "@heroui/react";
import type { ManualResourceType, ResourceSummary } from "@nexus/contracts";
import { useState } from "react";
import { ErrorState } from "../../../shared/ui/states";
import { buildManualBody, defaultCapabilities } from "../../resources/manual-form";
import { useCreateManualResource } from "../../resources/api";

const TYPES: ReadonlyArray<{ type: ManualResourceType; label: string }> = [
  { type: "terminal", label: "Terminal" },
  { type: "filesystem", label: "Files" },
];

/** Minimal extra resource bound to the machine it is created from: a type and a defaulted name. */
export function QuickResource({ environmentId, environmentName, onDone, onCancel }: { environmentId: string; environmentName: string; onDone: (resource: ResourceSummary) => void; onCancel: () => void }) {
  const create = useCreateManualResource();
  const [type, setType] = useState<ManualResourceType>("terminal");
  const [name, setName] = useState("");
  const label = TYPES.find((t) => t.type === type)?.label ?? "Resource";
  const effectiveName = name.trim() || `${label} of ${environmentName}`;
  return (
    <form
      className="flex flex-col gap-3"
      aria-label="Add a resource"
      data-testid="quick-resource"
      onSubmit={(e) => {
        e.preventDefault();
        const result = buildManualBody({ type, name: effectiveName, environmentId, capabilities: defaultCapabilities(type) });
        if ("errors" in result) return;
        create.mutate(result.body, { onSuccess: onDone });
      }}
    >
      <h3 className="text-[length:var(--nx-text-lg)]">Add a resource to {environmentName}</h3>
      <label className="flex flex-col gap-1 text-sm">
        Type
        <select value={type} onChange={(e) => { setType(e.target.value as ManualResourceType); }} className="nx-field p-2">
          {TYPES.map((t) => (
            <option key={t.type} value={t.type}>{t.label}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Name
        <input value={name} placeholder={effectiveName} onChange={(e) => { setName(e.target.value); }} className="nx-field p-2" maxLength={80} />
      </label>
      {create.isError ? <ErrorState error={create.error} title="Could not add the resource" /> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onPress={onCancel}>Cancel</Button>
        <Button type="submit" isDisabled={create.isPending}>Add</Button>
      </div>
    </form>
  );
}
