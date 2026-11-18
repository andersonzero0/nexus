import { Button } from "@heroui/react";
import type { ProviderCredential, ProviderCreate } from "@nexus/contracts";
import { useState } from "react";
import { ErrorState } from "../../../shared/ui/states";
import { useCreateProvider } from "../../providers/api";
import { KINDS, kindLabel, registry, sendsExternally } from "../../providers/provider-forms";

export const LOCAL_BASE_URL = "http://127.0.0.1:11434/v1";
const preferredKind = KINDS.includes("openai_compatible") ? "openai_compatible" : (KINDS[0] ?? "anthropic");

/** Minimal "connect a model": kind, base URL (prefilled for local kinds) or secret. The platform verifies it when it is saved. */
export function QuickModel({ onDone, onCancel }: { onDone: (provider: ProviderCredential) => void; onCancel?: () => void }) {
  const create = useCreateProvider();
  const [kind, setKind] = useState(preferredKind);
  const [baseUrl, setBaseUrl] = useState(LOCAL_BASE_URL);
  const [secret, setSecret] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const spec = registry.get(kind);
  const needsUrl = spec?.baseUrlRequired === true;
  const needsSecret = kind !== "scripted";
  const external = sendsExternally(kind, needsUrl ? baseUrl : "");
  const submit = (): void => {
    const body: ProviderCreate = { kind, label: kind === "openai_compatible" ? "Local model" : kindLabel(kind), ...(needsUrl && baseUrl ? { baseUrl } : {}), ...(needsSecret && secret ? { secret } : {}) };
    create.mutate(body, { onSuccess: onDone });
  };
  return (
    <form
      className="flex flex-col gap-3"
      aria-label="Connect a model"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3 className="text-[length:var(--nx-text-lg)]">Connect a model</h3>
      <label className="flex flex-col gap-1 text-sm">
        Kind
        <select value={kind} onChange={(e) => { setKind(e.target.value); setAcknowledged(false); }} className="nx-field p-2">
          {KINDS.map((k) => (
            <option key={k} value={k}>{kindLabel(k)}</option>
          ))}
        </select>
      </label>
      {needsUrl ? (
        <label className="flex flex-col gap-1 text-sm">
          Base URL
          <input value={baseUrl} onChange={(e) => { setBaseUrl(e.target.value); }} className="nx-field p-2" placeholder={LOCAL_BASE_URL} />
        </label>
      ) : null}
      {needsSecret ? (
        <label className="flex flex-col gap-1 text-sm">
          API key (write-only{spec?.secretRequired ? "" : ", optional"})
          <input type="password" autoComplete="off" value={secret} onChange={(e) => { setSecret(e.target.value); }} className="nx-field p-2" />
        </label>
      ) : null}
      {external ? (
        <label className="nx-card nx-card-attention flex items-start gap-2 p-2 text-sm">
          <input type="checkbox" checked={acknowledged} onChange={(e) => { setAcknowledged(e.target.checked); }} />
          <span>This sends task text and tool results to an external service. I understand.</span>
        </label>
      ) : null}
      {create.isError ? <ErrorState error={create.error} title="Could not connect the model" /> : null}
      <div className="flex justify-end gap-2">
        {onCancel ? <Button variant="secondary" onPress={onCancel}>Cancel</Button> : null}
        <Button type="submit" isDisabled={create.isPending || (external && !acknowledged) || (needsUrl && !baseUrl) || (spec?.secretRequired === true && !secret)}>
          Connect
        </Button>
      </div>
    </form>
  );
}
