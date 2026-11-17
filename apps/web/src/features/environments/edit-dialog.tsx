import { Button, FieldError, Input, Label, TextField } from "@heroui/react";
import type { Environment, EnvironmentTemplate } from "@nexus/contracts";
import { useState } from "react";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { useUpdateEnvironment } from "./api";
import { buildPatchBody, editDefaults, resolutionLabel, type EditFormValues } from "./model";

/** Edit name, CPU, memory and resolution. The name applies at once; the rest the next time the environment starts. */
export function EditEnvironmentDialog({ open, environment, template, onClose }: { open: boolean; environment: Environment; template: EnvironmentTemplate | undefined; onClose: () => void }) {
  const update = useUpdateEnvironment();
  const [values, setValues] = useState<EditFormValues | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof EditFormValues, string>>>({});
  const current = values ?? editDefaults(environment);
  const set = (patch: Partial<EditFormValues>): void => { setValues({ ...current, ...patch }); };
  const close = (): void => {
    setValues(null);
    setErrors({});
    update.reset();
    onClose();
  };
  if (!template) {
    return (
      <Dialog open={open} title="Edit environment" onClose={close}>
        <p className="text-sm">The template of this environment is not available.</p>
      </Dialog>
    );
  }
  const { params } = template.manifest;
  return (
    <Dialog open={open} title={`Edit ${environment.name}`} onClose={close}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const result = buildPatchBody(template, environment, current);
          if ("errors" in result) {
            setErrors(result.errors);
            return;
          }
          setErrors({});
          if (Object.keys(result.body).length === 0) {
            close();
            return;
          }
          update.mutate({ id: environment.id, body: result.body }, { onSuccess: close });
        }}
      >
        <TextField isRequired isInvalid={!!errors.name} name="name" value={current.name} onChange={(v) => { set({ name: v }); }}>
          <Label>Name</Label>
          <Input />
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
              <option key={resolutionLabel(r)} value={resolutionLabel(r)}>{resolutionLabel(r)}</option>
            ))}
          </select>
          {errors.resolution ? <span role="alert" className="border-l-4 border-danger pl-2 text-foreground">{errors.resolution}</span> : null}
        </label>
        <p className="text-sm text-muted">CPU, memory and resolution take effect the next time the environment starts{environment.status === "running" ? " (restart it to apply them now)" : ""}.</p>
        {update.isError ? <ErrorState error={update.error} title="Could not save the changes" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Cancel</Button>
          <Button type="submit" isDisabled={update.isPending}>Save changes</Button>
        </div>
      </form>
    </Dialog>
  );
}
