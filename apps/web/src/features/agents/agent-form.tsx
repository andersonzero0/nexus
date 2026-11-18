import { zodResolver } from "@hookform/resolvers/zod";
import { Button, FieldError, Input, Label, TextField } from "@heroui/react";
import { AgentCreateSchema, LimitsSchema, ModelSettingsSchema, type Agent } from "@nexus/contracts";
import { Controller, useForm } from "react-hook-form";
import type { z } from "zod";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { useProviderModels, useProviders } from "../providers/api";
import { useSaveAgent, useTools } from "./api";

type FormIn = z.input<typeof AgentCreateSchema>;
type FormOut = z.output<typeof AgentCreateSchema>;

const selectCls = "nx-field p-2";

const defaults = (agent?: Agent): FormIn =>
  agent
    ? { name: agent.name, description: agent.description, instructions: agent.instructions, providerCredentialId: agent.providerCredentialId, modelId: agent.modelId, modelSettings: agent.modelSettings, memoryMode: agent.memoryMode, limits: agent.limits, toolKeys: agent.toolKeys }
    : { name: "", description: "", instructions: "", providerCredentialId: null, modelId: null, modelSettings: ModelSettingsSchema.parse({}), memoryMode: "none", limits: LimitsSchema.parse({}), toolKeys: [] };

function flattenErrors(errors: object, prefix = ""): string[] {
  return Object.entries(errors).flatMap(([key, value]) => {
    const v = value as { message?: unknown } | undefined;
    const path = prefix ? `${prefix}.${key}` : key;
    if (v && typeof v.message === "string") return [`${path}: ${v.message}`];
    return v && typeof v === "object" ? flattenErrors(v, path) : [];
  });
}

export function AgentForm({ agent, onDone, onSaved }: { agent?: Agent | undefined; onDone: () => void; onSaved?: (agent: Agent) => void }) {
  const save = useSaveAgent();
  const providers = useProviders();
  const tools = useTools();
  const { control, handleSubmit, register, watch, formState } = useForm<FormIn, unknown, FormOut>({ resolver: zodResolver(AgentCreateSchema), defaultValues: defaults(agent) });
  const providerId = watch("providerCredentialId");
  const models = useProviderModels(providerId);
  const memoryMode = watch("memoryMode");

  if (tools.isPending || providers.isPending) return <LoadingState label="Loading form…" />;
  if (tools.isError) return <ErrorState error={tools.error} onRetry={() => void tools.refetch()} />;
  const visibleTools = tools.data.filter((t) => t.enabled && (memoryMode === "persistent" || !t.key.startsWith("memory.")));
  const global = visibleTools.filter((t) => t.kind === "global");
  const resource = visibleTools.filter((t) => t.kind !== "global");

  return (
    <form
      className="flex flex-col gap-4"
      noValidate
      aria-label={agent ? "Edit agent" : "Create agent"}
      onSubmit={(e) => {
        void handleSubmit((v) => {
          const onSuccess = (saved: Agent) => { onSaved?.(saved); onDone(); };
          if (agent) save.mutate({ id: agent.id, patch: { ...v, ifVersion: agent.version } }, { onSuccess });
          else save.mutate({ create: v }, { onSuccess });
        })(e);
      }}
    >
      <Controller control={control} name="name" render={({ field, fieldState }) => (
        <TextField isRequired isInvalid={fieldState.invalid} name="name" value={field.value} onChange={field.onChange} onBlur={field.onBlur}>
          <Label>Name</Label><Input /><FieldError>{fieldState.error?.message}</FieldError>
        </TextField>
      )} />
      <Controller control={control} name="description" render={({ field, fieldState }) => (
        <TextField isInvalid={fieldState.invalid} name="description" value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur}>
          <Label>Description</Label><Input /><FieldError>{fieldState.error?.message}</FieldError>
        </TextField>
      )} />
      <label className="flex flex-col gap-1 text-sm">
        Instructions
        <textarea {...register("instructions")} rows={5} className={selectCls} />
      </label>
      <div className="grid gap-4 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          Provider
          <select {...register("providerCredentialId", { setValueAs: (v: string) => (v === "" ? null : v) })} className={selectCls}>
            <option value="">— none —</option>
            {(providers.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Model
          <select {...register("modelId", { setValueAs: (v: string) => (v === "" ? null : v) })} className={selectCls} disabled={!providerId}>
            <option value="">— choose —</option>
            {(models.data ?? []).filter((m) => m.available).map((m) => <option key={m.id} value={m.modelId}>{m.displayName}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Effort
          <select {...register("modelSettings.effort")} className={selectCls}>
            {["low", "medium", "high", "xhigh", "max"].map((v) => <option key={v}>{v}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Memory
          <select {...register("memoryMode")} className={selectCls}>
            <option value="none">None</option>
            <option value="persistent">Persistent</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Max steps
          <input type="number" {...register("limits.maxSteps", { valueAsNumber: true })} className={selectCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Max duration (s)
          <input type="number" {...register("limits.maxDurationS", { valueAsNumber: true })} className={selectCls} />
        </label>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Tools</legend>
        <p className="text-xs text-[var(--nx-ink-2)]">Global tools work anywhere. Resource tools also need a permission grant on a specific resource.</p>
        {([{ label: "Global tools", list: global }, { label: "Resource tools (need a grant)", list: resource }] as const).map(({ label, list }) =>
          list.length > 0 ? (
            <div key={label} role="group" aria-label={label}>
              <p className="text-xs font-medium uppercase text-[var(--nx-ink-2)]">{label}</p>
              {list.map((t) => (
                <label key={t.key} className="flex items-start gap-2 py-1 text-sm">
                  <input type="checkbox" value={t.key} {...register("toolKeys")} />
                  <span><span className="[font-family:var(--nx-font-mono)]">{t.key}</span> — {t.description}</span>
                </label>
              ))}
            </div>
          ) : null,
        )}
      </fieldset>
      {Object.keys(formState.errors).length > 0 ? (
        <div role="alert" className="nx-card nx-card-danger p-3 text-sm">
          <p className="font-medium">Fix these fields before saving:</p>
          <ul className="list-disc pl-5">
            {flattenErrors(formState.errors).map((m) => <li key={m}>{m}</li>)}
          </ul>
        </div>
      ) : null}
      {save.isError ? <ErrorState error={save.error} title="Could not save agent" /> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onPress={onDone}>Cancel</Button>
        <Button type="submit" isDisabled={save.isPending}>{agent ? "Save changes" : "Create agent"}</Button>
      </div>
    </form>
  );
}
