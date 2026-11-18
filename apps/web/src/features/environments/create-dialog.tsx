import { Button, FieldError, Input, Label, TextField } from "@heroui/react";
import type { Environment, EnvironmentCreateBody, EnvironmentTemplate } from "@nexus/contracts";
import { useState } from "react";
import { Dialog } from "../../shared/ui/dialog";
import { WaitCompanion } from "../../shared/personality/slots";
import { ErrorState } from "../../shared/ui/states";
import { useCreateEnvironment, usePrepareTemplate } from "./api";
import { resolutionLabel } from "./model";

export interface CreateFormValues {
  name: string;
  cpuCores: string;
  memoryMb: string;
  resolution: string;
}

/** Validates the create form against the template manifest bounds; returns field errors or the request body. */
export function buildCreateBody(template: EnvironmentTemplate, values: CreateFormValues): { body: EnvironmentCreateBody } | { errors: Partial<Record<keyof CreateFormValues, string>> } {
  const { params } = template.manifest;
  const errors: Partial<Record<keyof CreateFormValues, string>> = {};
  const name = values.name.trim();
  if (!name) errors.name = "Name is required.";
  else if (name.length > 80) errors.name = "Name must be at most 80 characters.";
  const cpu = Number(values.cpuCores);
  if (!Number.isFinite(cpu) || cpu < params.cpuCores.min || cpu > params.cpuCores.max) errors.cpuCores = `CPU cores must be between ${String(params.cpuCores.min)} and ${String(params.cpuCores.max)}.`;
  const mem = Number(values.memoryMb);
  if (!Number.isInteger(mem) || mem < params.memoryMb.min || mem > params.memoryMb.max) errors.memoryMb = `Memory must be between ${String(params.memoryMb.min)} and ${String(params.memoryMb.max)} MB.`;
  const resolution = params.resolution.allowed.find((r) => resolutionLabel(r) === values.resolution);
  if (!resolution) errors.resolution = "Choose one of the supported resolutions.";
  if (Object.keys(errors).length > 0 || !resolution) return { errors };
  return { body: { name, templateId: template.id, cpuCores: cpu, memoryMb: mem, resolution, startNow: true } };
}

function ImageStatus({ template }: { template: EnvironmentTemplate }) {
  const prepare = usePrepareTemplate();
  if (template.imageStatus === "ready") return <p className="text-sm text-[var(--nx-ink-2)]">Image ready.</p>;
  if (template.imageStatus === "building") {
    return (
      <p role="status" className="text-sm">
        Preparing the {template.name} image… this can take a few minutes the first time.
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-2 text-sm">
      <p>{template.imageStatus === "failed" ? `Image build failed: ${template.imageError ?? "unknown error"}` : "The image for this template is not built yet."}</p>
      <Button size="sm" variant="secondary" isDisabled={prepare.isPending} onPress={() => { prepare.mutate(template.id); }}>
        {template.imageStatus === "failed" ? "Retry image build" : "Prepare image"}
      </Button>
      {prepare.isError ? <ErrorState error={prepare.error} title="Could not start the image build" /> : null}
    </div>
  );
}

export function CreateEnvironmentDialog({ open, templates, onClose, onCreated }: { open: boolean; templates: EnvironmentTemplate[]; onClose: () => void; onCreated?: (environment: Environment) => void }) {
  const create = useCreateEnvironment();
  const [templateId, setTemplateId] = useState<string>(templates[0]?.id ?? "");
  const template = templates.find((t) => t.id === templateId) ?? templates[0];
  const [values, setValues] = useState<CreateFormValues | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof CreateFormValues, string>>>({});
  const defaults = (t: EnvironmentTemplate): CreateFormValues => ({
    name: "",
    cpuCores: String(t.manifest.params.cpuCores.default),
    memoryMb: String(t.manifest.params.memoryMb.default),
    resolution: resolutionLabel(t.manifest.params.resolution.default),
  });
  const current = values ?? (template ? defaults(template) : null);
  const close = () => {
    setValues(null);
    setErrors({});
    create.reset();
    onClose();
  };
  if (!template || !current) {
    return (
      <Dialog open={open} title="New environment" onClose={close}>
        <p className="text-sm">No environment templates are available.</p>
      </Dialog>
    );
  }
  const set = (patch: Partial<CreateFormValues>) => { setValues({ ...current, ...patch }); };
  const { params } = template.manifest;
  const canStart = template.imageStatus === "ready";
  if (create.isPending) {
    // the waiting state after "Create and start": a status line and, for a wait that drags on, a small friend — never next to a field
    return (
      <Dialog open={open} title="New environment" onClose={close}>
        <div className="flex flex-col items-center gap-3 p-4 text-center">
          <p role="status">Creating your machine…</p>
          <WaitCompanion />
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open={open} title="New environment" onClose={close}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const result = buildCreateBody(template, current);
          if ("errors" in result) {
            setErrors(result.errors);
            return;
          }
          setErrors({});
          create.mutate(result.body, { onSuccess: (created) => { onCreated?.(created); close(); } });
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          Template
          <select
            value={template.id}
            onChange={(e) => {
              setTemplateId(e.target.value);
              setValues(null);
              setErrors({});
            }}
            className="nx-field p-2"
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <ImageStatus template={template} />
        <TextField isRequired isInvalid={!!errors.name} name="name" value={current.name} onChange={(v) => { set({ name: v }); }}>
          <Label>Name</Label>
          <Input placeholder="e.g. Research desktop" />
          <FieldError>{errors.name}</FieldError>
        </TextField>
        <TextField isInvalid={!!errors.cpuCores} name="cpuCores" type="number" value={current.cpuCores} onChange={(v) => { set({ cpuCores: v }); }}>
          <Label>CPU cores ({params.cpuCores.min}–{params.cpuCores.max})</Label>
          <Input min={params.cpuCores.min} max={params.cpuCores.max} step="0.5" />
          <FieldError>{errors.cpuCores}</FieldError>
        </TextField>
        <TextField isInvalid={!!errors.memoryMb} name="memoryMb" type="number" value={current.memoryMb} onChange={(v) => { set({ memoryMb: v }); }}>
          <Label>Memory in MB ({params.memoryMb.min}–{params.memoryMb.max})</Label>
          <Input min={params.memoryMb.min} max={params.memoryMb.max} step="256" />
          <FieldError>{errors.memoryMb}</FieldError>
        </TextField>
        <label className="flex flex-col gap-1 text-sm">
          Resolution
          <select value={current.resolution} onChange={(e) => { set({ resolution: e.target.value }); }} className="nx-field p-2">
            {params.resolution.allowed.map((r) => (
              <option key={resolutionLabel(r)} value={resolutionLabel(r)}>
                {resolutionLabel(r)}
              </option>
            ))}
          </select>
          {errors.resolution ? <span role="alert" className="text-[var(--nx-status-danger-ink)]">{errors.resolution}</span> : null}
        </label>
        {create.isError ? <ErrorState error={create.error} title="Could not create the environment" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>
            Cancel
          </Button>
          <Button type="submit" isDisabled={!canStart}>
            Create and start
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

