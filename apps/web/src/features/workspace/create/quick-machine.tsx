import { Button } from "@heroui/react";
import type { Environment, EnvironmentTemplate } from "@nexus/contracts";
import { useState } from "react";
import { ErrorState, LoadingState } from "../../../shared/ui/states";
import { buildCreateBody } from "../../environments/create-dialog";
import { useCreateEnvironment, useEnvironmentTemplates, usePrepareTemplate } from "../../environments/api";
import { memoryLabel, resolutionLabel } from "../../environments/model";

export const PRESETS = {
  small: { label: "Small", cpuCores: 1, memoryMb: 2048 },
  medium: { label: "Medium", cpuCores: 2, memoryMb: 4096 },
  large: { label: "Large", cpuCores: 4, memoryMb: 8192 },
} as const;
export type PresetKey = keyof typeof PRESETS;

/**
 * A preset clamped to what the template allows. The web app cannot read the host's free capacity (no endpoint, FR-034): when the host
 * has less, the platform fails the machine and the block shows the reason in place, with retry / edit / delete.
 */
export function clampedPreset(template: EnvironmentTemplate, preset: PresetKey = "medium"): { cpuCores: number; memoryMb: number } {
  const { cpuCores, memoryMb } = template.manifest.params;
  const p = PRESETS[preset];
  return {
    cpuCores: Math.min(cpuCores.max, Math.max(cpuCores.min, p.cpuCores)),
    memoryMb: Math.min(memoryMb.max, Math.max(memoryMb.min, p.memoryMb)),
  };
}

/** Minimal machine: name "Machine N", template `linux-desktop`, Medium size, default resolution, start now. */
export function QuickMachine({ existingCount, onDone, onCancel, onAdvanced }: { existingCount: number; onDone: (environment: Environment) => void; onCancel: () => void; onAdvanced: () => void }) {
  const templates = useEnvironmentTemplates();
  const create = useCreateEnvironment();
  const prepare = usePrepareTemplate();
  const [name, setName] = useState(`Machine ${String(existingCount + 1)}`);
  const [preset, setPreset] = useState<PresetKey>("medium");
  if (templates.isPending) return <LoadingState label="Loading…" />;
  if (templates.isError) return <ErrorState error={templates.error} onRetry={() => void templates.refetch()} />;
  const template = templates.data.find((t) => t.manifest.key === "linux-desktop") ?? templates.data[0];
  if (!template) return <p className="text-sm">No machine templates are available.</p>;
  const size = clampedPreset(template, preset);
  const submit = (): void => {
    const result = buildCreateBody(template, { name, cpuCores: String(size.cpuCores), memoryMb: String(size.memoryMb), resolution: resolutionLabel(template.manifest.params.resolution.default) });
    if ("errors" in result) return;
    create.mutate(result.body, { onSuccess: onDone });
  };
  const ready = template.imageStatus === "ready";
  return (
    <form
      className="flex flex-col gap-3"
      aria-label="New machine"
      data-testid="quick-machine"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3 className="text-[length:var(--nx-text-lg)]">New machine</h3>
      <label className="flex flex-col gap-1 text-sm">
        Name
        <input value={name} onChange={(e) => { setName(e.target.value); }} className="nx-field p-2" maxLength={80} />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Size
        <select aria-label="Size" value={preset} onChange={(e) => { setPreset(e.target.value as PresetKey); }} className="nx-field p-2">
          {(Object.keys(PRESETS) as PresetKey[]).map((k) => (
            <option key={k} value={k}>{PRESETS[k].label}</option>
          ))}
        </select>
      </label>
      <p className="text-sm text-[var(--nx-ink-2)]" data-testid="quick-machine-size">
        {template.name} · {PRESETS[preset].label}: <span data-testid="quick-machine-cpu">{size.cpuCores}</span> CPU · <span data-testid="quick-machine-memory">{memoryLabel(size.memoryMb)}</span> · starts right away
      </p>
      {!ready ? (
        <div className="flex flex-col items-start gap-2 text-sm" role="status">
          <p>{template.imageStatus === "building" ? `Preparing the ${template.name} image…` : "The image for this machine is not built yet."}</p>
          {template.imageStatus !== "building" ? (
            <Button size="sm" variant="secondary" isDisabled={prepare.isPending} onPress={() => { prepare.mutate(template.id); }}>
              Prepare image
            </Button>
          ) : null}
        </div>
      ) : null}
      {create.isError ? <ErrorState error={create.error} title="Could not create the machine" /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onPress={onAdvanced}>Advanced…</Button>
        <Button variant="secondary" onPress={onCancel}>Cancel</Button>
        <Button type="submit" isDisabled={create.isPending || !ready || name.trim().length === 0}>Create</Button>
      </div>
    </form>
  );
}
