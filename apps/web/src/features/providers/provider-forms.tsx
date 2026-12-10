import { zodResolver } from "@hookform/resolvers/zod";
import { Button, FieldError, Input, Label, TextField } from "@heroui/react";
import { PricingPatchSchema, ProviderCreateSchema, ProviderPatchSchema, createModelProviderRegistry, type ModelCatalogEntry, type PricingPatch, type ProviderCreate, type ProviderCredential, type ProviderDeleteResult } from "@nexus/contracts";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState, QueryState, errorMessage } from "../../shared/ui/states";
import { StatusMark } from "../../shared/ui/status-mark";
import { useCreateProvider, useDeleteProvider, useProviderModels, useRefreshModels, useSetModelPricing, useSetModelVision, useUpdateProvider, useVerifyProvider } from "./api";

export const registry = createModelProviderRegistry();
export const KINDS = [...registry.kinds(), ...(import.meta.env.DEV ? ["scripted"] : [])];
const KIND_LABEL: Record<string, string> = { scripted: "Scripted (deterministic, local)" };
export const kindLabel = (kind: string): string => KIND_LABEL[kind] ?? registry.get(kind)?.displayName ?? kind;

/** Masked secret as stored hint: `••••abcd` (the secret itself is never shown). */
export const maskedSecret = (hint: string | null): string => (hint ? `••••${hint}` : "No secret");

export function sendsExternally(kind: string, baseUrl: string): boolean {
  if (kind === "scripted") return false;
  return registry.get(kind)?.sendsDataExternally(baseUrl || null) ?? true;
}

export function AddProviderDialog({ open, onClose, onAdded, initial }: { open: boolean; onClose: () => void; onAdded?: (provider: ProviderCredential) => void; initial?: Partial<ProviderCreate> }) {
  const create = useCreateProvider();
  const [acknowledged, setAcknowledged] = useState(false);
  const { control, handleSubmit, watch, register, reset } = useForm<ProviderCreate>({
    resolver: zodResolver(ProviderCreateSchema),
    defaultValues: { kind: KINDS[0] ?? "anthropic", label: "", ...initial },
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
            create.mutate(body, { onSuccess: (created) => { onAdded?.(created); close(); } });
          })(e);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          Provider kind
          <select {...register("kind")} className="nx-field p-2">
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
          <div role="note" className="nx-card nx-card-attention p-3 text-sm">
            <p className="font-medium">This provider sends data to an external service.</p>
            <p className="mb-2 text-[var(--nx-ink-2)]">Task text, agent instructions and tool results are sent to it when an agent runs.</p>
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

export function ProviderRow({ provider, onDeleted, onEdit }: { provider: ProviderCredential; onDeleted: (r: ProviderDeleteResult, label: string) => void; onEdit?: (provider: ProviderCredential) => void }) {
  const verify = useVerifyProvider();
  const del = useDeleteProvider();
  const [confirming, setConfirming] = useState(false);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 nx-card p-4" data-testid="provider-row">
      <div>
        <p className="font-medium">{provider.label}</p>
        <p className="text-sm text-[var(--nx-ink-2)]">
          {kindLabel(provider.kind)} · <span aria-label="Masked secret">{maskedSecret(provider.secretHint)}</span>
          {provider.baseUrl ? ` · ${provider.baseUrl}` : ""}
        </p>
        {provider.sendsDataExternally ? <p className="text-sm text-[var(--nx-ink-2)]">Sends data to an external service.</p> : null}
        {provider.statusReason ? <p className="text-sm text-[var(--nx-status-danger-ink)]">{provider.statusReason}</p> : null}
        {verify.isError ? <p role="alert" className="text-sm text-[var(--nx-status-danger-ink)]">{errorMessage(verify.error)}</p> : null}
      </div>
      <div className="flex items-center gap-2">
        <StatusMark domain="provider" value={provider.status} />
        <Button size="sm" variant="secondary" isDisabled={verify.isPending} onPress={() => { verify.mutate(provider.id); }}>
          Verify
        </Button>
        {onEdit ? (
          <Button size="sm" variant="secondary" onPress={() => { onEdit(provider); }}>
            Edit
          </Button>
        ) : null}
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
              // mutateAsync, not mutate(…, { onSuccess }): the list refetch removes this row, and an unmounted row never runs per-call callbacks
              void del.mutateAsync(provider.id).then(
                (result) => {
                  setConfirming(false);
                  onDeleted(result, provider.label);
                },
                () => undefined, // del.isError renders the failure above
              );
            }}
          >
            Delete credential
          </Button>
        </div>
      </Dialog>
    </li>
  );
}

/** Edit label, base URL or secret of a provider; the secret is write-only (blank keeps the stored one). */
export function EditProviderDialog({ provider, onClose }: { provider: ProviderCredential | null; onClose: () => void }) {
  const update = useUpdateProvider();
  const [label, setLabel] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const close = (): void => {
    setLabel(null);
    setBaseUrl(null);
    setSecret("");
    setError(null);
    update.reset();
    onClose();
  };
  if (!provider) return <Dialog open={false} title="Edit model connection" onClose={close}>{null}</Dialog>;
  const showBaseUrl = provider.baseUrl !== null || provider.kind === "openai_compatible";
  return (
    <Dialog open title={`Edit “${provider.label}”`} onClose={close}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const patch: { label?: string; baseUrl?: string; secret?: string } = {};
          if (label !== null && label !== provider.label) patch.label = label;
          if (baseUrl !== null && baseUrl !== (provider.baseUrl ?? "")) patch.baseUrl = baseUrl;
          if (secret) patch.secret = secret;
          const parsed = ProviderPatchSchema.safeParse(patch);
          if (!parsed.success) {
            setError(parsed.error.issues.map((i) => i.message).join(" "));
            return;
          }
          setError(null);
          update.mutate({ id: provider.id, body: parsed.data }, { onSuccess: close });
        }}
      >
        <TextField name="label" value={label ?? provider.label} onChange={setLabel}>
          <Label>Label</Label>
          <Input />
        </TextField>
        {showBaseUrl ? (
          <TextField name="baseUrl" value={baseUrl ?? provider.baseUrl ?? ""} onChange={setBaseUrl}>
            <Label>Base URL</Label>
            <Input />
          </TextField>
        ) : null}
        {provider.kind !== "scripted" ? (
          <TextField name="secret" type="password" value={secret} onChange={setSecret}>
            <Label>New API key (write-only, leave empty to keep {maskedSecret(provider.secretHint)})</Label>
            <Input autoComplete="off" />
          </TextField>
        ) : null}
        {error ? <p role="alert" className="text-sm text-[var(--nx-status-danger-ink)]">{error}</p> : null}
        {update.isError ? <ErrorState error={update.error} title="Could not save" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Cancel</Button>
          <Button type="submit" isDisabled={update.isPending}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

const price = (v: number | null): string => (v === null ? "not set" : `$${String(v)}`);

function PricingForm({ providerId, model, onDone }: { providerId: string; model: ModelCatalogEntry; onDone: () => void }) {
  const set = useSetModelPricing();
  const [input, setInput] = useState(String(model.priceInputPerMTok ?? ""));
  const [output, setOutput] = useState(String(model.priceOutputPerMTok ?? ""));
  const [cache, setCache] = useState(String(model.priceCacheReadPerMTok ?? ""));
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-2"
      aria-label={`Pricing for ${model.displayName}`}
      onSubmit={(e) => {
        e.preventDefault();
        const candidate: Partial<PricingPatch> = { inputPerMTok: Number(input), outputPerMTok: Number(output), ...(cache === "" ? {} : { cacheReadPerMTok: Number(cache) }) };
        const parsed = PricingPatchSchema.safeParse(candidate);
        if (!parsed.success || input === "" || output === "") {
          setError("Enter prices per million tokens as numbers of 0 or more.");
          return;
        }
        setError(null);
        set.mutate({ providerId, modelId: model.modelId, body: parsed.data }, { onSuccess: onDone });
      }}
    >
      <div className="grid grid-cols-3 gap-2">
        {([["Input", input, setInput], ["Output", output, setOutput], ["Cache read", cache, setCache]] as const).map(([name, value, setter]) => (
          <label key={name} className="flex flex-col gap-1 text-xs">
            {name} / M tokens
            <input className="nx-field px-2 py-1 text-sm" inputMode="decimal" value={value} onChange={(e) => { setter(e.target.value); }} />
          </label>
        ))}
      </div>
      {error ? <p role="alert" className="text-xs text-[var(--nx-status-danger-ink)]">{error}</p> : null}
      {set.isError ? <p role="alert" className="text-xs text-[var(--nx-status-danger-ink)]">{errorMessage(set.error)}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" isDisabled={set.isPending}>Save prices</Button>
        <Button size="sm" variant="secondary" onPress={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

/** Models of one provider with a refresh and a price editor (what a run is estimated to cost is based on these prices). */
export function ModelList({ provider }: { provider: ProviderCredential }) {
  const models = useProviderModels(provider.id);
  const refresh = useRefreshModels();
  const setVision = useSetModelVision();
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section aria-label={`Models of ${provider.label}`} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-medium">Models</h4>
        <Button size="sm" variant="secondary" isDisabled={refresh.isPending} onPress={() => { refresh.mutate(provider.id); }}>
          Refresh models
        </Button>
      </div>
      {refresh.isError ? <p role="alert" className="text-sm text-[var(--nx-status-danger-ink)]">{errorMessage(refresh.error)}</p> : null}
      <QueryState query={models} isEmpty={(items) => items.length === 0} empty={{ title: "No models", description: "Verify the connection, then refresh." }} loadingLabel="Loading models…">
        {(items) => (
          <ul className="flex flex-col gap-2" aria-label="Models">
            {items.map((m) => (
              <li key={m.id} className="nx-card flex flex-col gap-1 p-2 text-sm" data-testid="model-row">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{m.displayName}</span>
                  <Button size="sm" variant="ghost" onPress={() => { setEditing(editing === m.id ? null : m.id); }}>
                    Prices
                  </Button>
                </div>
                <p className="text-xs text-[var(--nx-ink-2)]">
                  in {price(m.priceInputPerMTok)} · out {price(m.priceOutputPerMTok)} per M tokens{m.available ? "" : " · not offered now"}
                </p>
                <label className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={m.supportsVision}
                    disabled={setVision.isPending}
                    onChange={(e) => { setVision.mutate({ providerId: provider.id, modelId: m.modelId, body: { supportsVision: e.target.checked } }); }}
                  />
                  <span>Sees images{m.visionSource === "detected" ? " (guessed from the name)" : ""}</span>
                </label>
                {editing === m.id ? <PricingForm providerId={provider.id} model={m} onDone={() => { setEditing(null); }} /> : null}
              </li>
            ))}
          </ul>
        )}
      </QueryState>
    </section>
  );
}
