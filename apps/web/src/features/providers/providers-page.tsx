import { zodResolver } from "@hookform/resolvers/zod";
import { Button, FieldError, Input, Label, TextField } from "@heroui/react";
import { ProviderCreateSchema, createModelProviderRegistry, type ProviderCreate, type ProviderCredential, type ProviderDeleteResult } from "@nexus/contracts";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { ErrorState, PageLayout, QueryState, SuccessState, errorMessage } from "../../shared/ui/states";
import { useCreateProvider, useDeleteProvider, useProviders, useVerifyProvider } from "./api";

const registry = createModelProviderRegistry();
const KINDS = [...registry.kinds(), ...(import.meta.env.DEV ? ["scripted"] : [])];
const KIND_LABEL: Record<string, string> = { scripted: "Scripted (deterministic, local)" };
const kindLabel = (kind: string): string => KIND_LABEL[kind] ?? registry.get(kind)?.displayName ?? kind;
const TONE = { valid: "success", invalid: "danger", unverified: "warning" } as const;

/** Masked secret as stored hint: `••••abcd` (the secret itself is never shown). */
export const maskedSecret = (hint: string | null): string => (hint ? `••••${hint}` : "No secret");

function sendsExternally(kind: string, baseUrl: string): boolean {
  if (kind === "scripted") return false;
  return registry.get(kind)?.sendsDataExternally(baseUrl || null) ?? true;
}

function AddProviderDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateProvider();
  const [acknowledged, setAcknowledged] = useState(false);
  const { control, handleSubmit, watch, register, reset } = useForm<ProviderCreate>({
    resolver: zodResolver(ProviderCreateSchema),
    defaultValues: { kind: KINDS[0] ?? "anthropic", label: "" },
  });
  const kind = watch("kind");
  const baseUrl = watch("baseUrl") ?? "";
  const spec = registry.get(kind);
  const external = sendsExternally(kind, baseUrl);
  const close = () => {
    reset();
    setAcknowledged(false);
    create.reset();
    onClose();
  };
  return (
    <Dialog open={open} title="Add model provider" onClose={close}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          void handleSubmit((v) => {
            const body: ProviderCreate = { kind: v.kind, label: v.label, ...(v.baseUrl ? { baseUrl: v.baseUrl } : {}), ...(v.secret ? { secret: v.secret } : {}) };
            create.mutate(body, { onSuccess: close });
          })(e);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          Provider kind
          <select {...register("kind")} className="rounded-[var(--nx-radius-md)] border border-separator bg-background p-2">
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {kindLabel(k)}
              </option>
            ))}
          </select>
        </label>
        <Controller
          control={control}
          name="label"
          render={({ field, fieldState }) => (
            <TextField isRequired isInvalid={fieldState.invalid} name="label" value={field.value} onChange={field.onChange} onBlur={field.onBlur}>
              <Label>Label</Label>
              <Input placeholder="e.g. Local Ollama" />
              <FieldError>{fieldState.error?.message}</FieldError>
            </TextField>
          )}
        />
        {spec?.baseUrlRequired || kind === "openai_compatible" ? (
          <Controller
            control={control}
            name="baseUrl"
            render={({ field, fieldState }) => (
              <TextField isRequired isInvalid={fieldState.invalid} name="baseUrl" value={field.value ?? ""} onChange={(v) => { field.onChange(v === "" ? undefined : v); }} onBlur={field.onBlur}>
                <Label>Base URL</Label>
                <Input placeholder="http://127.0.0.1:11434/v1" />
                <FieldError>{fieldState.error?.message}</FieldError>
              </TextField>
            )}
          />
        ) : null}
        {kind !== "scripted" ? (
          <Controller
            control={control}
            name="secret"
            render={({ field, fieldState }) => (
              <TextField isRequired={spec?.secretRequired ?? false} isInvalid={fieldState.invalid} name="secret" type="password" value={field.value ?? ""} onChange={(v) => { field.onChange(v === "" ? undefined : v); }} onBlur={field.onBlur}>
                <Label>API key (write-only)</Label>
                <Input autoComplete="off" />
                <FieldError>{fieldState.error?.message}</FieldError>
              </TextField>
            )}
          />
        ) : null}
        {external ? (
          <div role="note" className="rounded-[var(--nx-radius-md)] border border-warning p-3 text-sm">
            <p className="font-medium">This provider sends data to an external service.</p>
            <p className="mb-2 text-muted">Task text, agent instructions and tool results are sent to it when an agent runs.</p>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={acknowledged} onChange={(e) => { setAcknowledged(e.target.checked); }} />I understand
            </label>
          </div>
        ) : null}
        {create.isError ? <ErrorState error={create.error} title="Could not add provider" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>
            Cancel
          </Button>
          <Button type="submit" isDisabled={create.isPending || (external && !acknowledged)}>
            Add provider
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ProviderRow({ provider, onDeleted }: { provider: ProviderCredential; onDeleted: (r: ProviderDeleteResult, label: string) => void }) {
  const verify = useVerifyProvider();
  const del = useDeleteProvider();
  const [confirming, setConfirming] = useState(false);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-md)] border border-separator p-4" data-testid="provider-row">
      <div>
        <p className="font-medium">{provider.label}</p>
        <p className="text-sm text-muted">
          {kindLabel(provider.kind)} · <span aria-label="Masked secret">{maskedSecret(provider.secretHint)}</span>
          {provider.baseUrl ? ` · ${provider.baseUrl}` : ""}
        </p>
        {provider.sendsDataExternally ? <p className="text-sm text-muted">Sends data to an external service.</p> : null}
        {provider.statusReason ? <p className="text-sm text-danger">{provider.statusReason}</p> : null}
        {verify.isError ? <p role="alert" className="text-sm text-danger">{errorMessage(verify.error)}</p> : null}
      </div>
      <div className="flex items-center gap-2">
        <Chip tone={TONE[provider.status]}>{provider.status}</Chip>
        <Button size="sm" variant="secondary" isDisabled={verify.isPending} onPress={() => { verify.mutate(provider.id); }}>
          Verify
        </Button>
        <Button size="sm" variant="danger-soft" onPress={() => { setConfirming(true); }}>
          Delete
        </Button>
      </div>
      <Dialog open={confirming} title={`Delete “${provider.label}”?`} onClose={() => { setConfirming(false); }}>
        <p className="mb-4 text-sm">The stored credential is permanently removed. Agents using it become misconfigured and cannot run until another provider is chosen.</p>
        {del.isError ? <ErrorState error={del.error} title="Could not delete" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={() => { setConfirming(false); }}>
            Cancel
          </Button>
          <Button
            variant="danger"
            isDisabled={del.isPending}
            onPress={() => {
              del.mutate(provider.id, {
                onSuccess: (result) => {
                  setConfirming(false);
                  onDeleted(result, provider.label);
                },
              });
            }}
          >
            Delete credential
          </Button>
        </div>
      </Dialog>
    </li>
  );
}

export function ProvidersPage() {
  const providers = useProviders();
  const [adding, setAdding] = useState(false);
  const [deleted, setDeleted] = useState<{ label: string; result: ProviderDeleteResult } | null>(null);
  return (
    <PageLayout
      title="Model providers"
      description="Credentials agents use to reach a model. Secrets are write-only and stay on this machine."
      actions={<Button onPress={() => { setAdding(true); }}>Add provider</Button>}
    >
      {deleted ? (
        <SuccessState
          title={`Deleted “${deleted.label}”`}
          description={deleted.result.affectedAgents.length > 0 ? `Affected agents: ${deleted.result.affectedAgents.map((a) => a.name).join(", ")}` : "No agents were using it."}
        />
      ) : null}
      <QueryState
        query={providers}
        isEmpty={(items) => items.length === 0}
        empty={{ title: "No providers yet", description: "Add a model provider to let agents think.", action: <Button onPress={() => { setAdding(true); }}>Add provider</Button> }}
        loadingLabel="Loading providers…"
      >
        {(items) => (
          <ul className="flex flex-col gap-3" aria-label="Providers">
            {items.map((p) => (
              <ProviderRow key={p.id} provider={p} onDeleted={(result, label) => { setDeleted({ result, label }); }} />
            ))}
          </ul>
        )}
      </QueryState>
      <AddProviderDialog open={adding} onClose={() => { setAdding(false); }} />
    </PageLayout>
  );
}
