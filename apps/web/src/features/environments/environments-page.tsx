import { Button, FieldError, Input, Label, TextField } from "@heroui/react";
import type { EnvironmentCreateBody, EnvironmentSummary, EnvironmentTemplate } from "@nexus/contracts";
import { useState } from "react";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { ErrorState, PageLayout, QueryState } from "../../shared/ui/states";
import { useCreateEnvironment, useEnvironmentAction, useEnvironments, useEnvironmentTemplates, useEnvironmentsLive, usePrepareTemplate } from "./api";
import { ConfirmDialog } from "./confirm-dialog";
import { EnvironmentDetailDialog, STATUS_TONE } from "./detail";
import { useEnvironmentLifecycle } from "./lifecycle-controls";
import { memoryLabel, resolutionLabel } from "./model";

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
  if (template.imageStatus === "ready") return <p className="text-sm text-muted">Image ready.</p>;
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

function CreateEnvironmentDialog({ open, templates, onClose }: { open: boolean; templates: EnvironmentTemplate[]; onClose: () => void }) {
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
          create.mutate(result.body, { onSuccess: close });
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
            className="rounded-[var(--nx-radius-md)] border border-separator bg-background p-2"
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
          <select value={current.resolution} onChange={(e) => { set({ resolution: e.target.value }); }} className="rounded-[var(--nx-radius-md)] border border-separator bg-background p-2">
            {params.resolution.allowed.map((r) => (
              <option key={resolutionLabel(r)} value={resolutionLabel(r)}>
                {resolutionLabel(r)}
              </option>
            ))}
          </select>
          {errors.resolution ? <span role="alert" className="text-danger">{errors.resolution}</span> : null}
        </label>
        {create.isError ? <ErrorState error={create.error} title="Could not create the environment" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>
            Cancel
          </Button>
          <Button type="submit" isDisabled={create.isPending || !canStart}>
            Create and start
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function EnvironmentRow({ environment, onOpen }: { environment: EnvironmentSummary; onOpen: () => void }) {
  const start = useEnvironmentAction("start");
  const life = useEnvironmentLifecycle(environment.id);
  const canStart = environment.status === "stopped" || environment.status === "failed";
  const canStop = environment.status === "running";
  const error = start.error ?? life.error;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-md)] border border-separator p-4" data-testid="environment-row">
      <div>
        <p className="font-medium">{environment.name}</p>
        <p className="text-sm text-muted">
          {environment.templateKey} · {environment.cpuCores} CPU · {memoryLabel(environment.memoryMb)} · {resolutionLabel(environment.resolution)} · {environment.resourceCount} resources
          {environment.paramsPending ? " · new settings apply on next start" : ""}
        </p>
        {environment.statusReason ? <p className="text-sm border-l-4 border-danger pl-2 text-foreground">{environment.statusReason}</p> : null}
        {error ? <p role="alert" className="text-sm border-l-4 border-danger pl-2 text-foreground">{error instanceof Error ? error.message : "The action failed."}</p> : null}
      </div>
      <div className="flex items-center gap-2">
        <Chip tone={STATUS_TONE[environment.status]}>{environment.status}</Chip>
        {canStart ? (
          <Button size="sm" variant="secondary" isDisabled={start.isPending} onPress={() => { start.mutate(environment.id); }}>
            Start
          </Button>
        ) : null}
        {canStop ? (
          <Button size="sm" variant="secondary" isDisabled={life.busy} onPress={() => { life.request("stop"); }}>
            Stop
          </Button>
        ) : null}
        <Button size="sm" variant="secondary" onPress={onOpen}>Details</Button>
      </div>
      <ConfirmDialog
        open={life.pending !== null}
        action={life.pending?.action ?? "stop"}
        environmentName={environment.name}
        confirmation={life.pending?.confirmation}
        busy={life.busy}
        error={life.dialogError}
        onConfirm={life.confirm}
        onCancel={life.cancel}
      />
    </li>
  );
}

export function EnvironmentsPage() {
  useEnvironmentsLive();
  const environments = useEnvironments();
  const templates = useEnvironmentTemplates();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const openTemplate = (templates.data ?? []).find((t) => t.key === (environments.data ?? []).find((e) => e.id === openId)?.templateKey);
  return (
    <PageLayout
      title="Environments"
      description="Isolated desktops your agents can use. Each one exposes a desktop, a browser, a terminal and files as resources."
      actions={<Button onPress={() => { setCreating(true); }}>New environment</Button>}
    >
      <QueryState
        query={environments}
        isEmpty={(items) => items.length === 0}
        empty={{ title: "No environments yet", description: "Create an environment to give agents a desktop and a browser.", action: <Button onPress={() => { setCreating(true); }}>New environment</Button> }}
        loadingLabel="Loading environments…"
      >
        {(items) => (
          <ul className="flex flex-col gap-3" aria-label="Environments">
            {items.map((e) => (
              <EnvironmentRow key={e.id} environment={e} onOpen={() => { setOpenId(e.id); }} />
            ))}
          </ul>
        )}
      </QueryState>
      <EnvironmentDetailDialog environmentId={openId} template={openTemplate} onClose={() => { setOpenId(null); }} />
      <CreateEnvironmentDialog open={creating} templates={templates.data ?? []} onClose={() => { setCreating(false); }} />
    </PageLayout>
  );
}
