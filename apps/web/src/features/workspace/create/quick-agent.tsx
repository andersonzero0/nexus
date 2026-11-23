import { Button } from "@heroui/react";
import { AgentCreateSchema, LimitsSchema, ModelSettingsSchema, type Agent, type EnvironmentTemplate, type ResourceSummary, type ToolSummary } from "@nexus/contracts";
import { useMemo, useState } from "react";
import { ErrorState, LoadingState } from "../../../shared/ui/states";
import { useSaveAgent, useTools } from "../../agents/api";
import { useEnvironmentTemplates } from "../../environments/api";
import { useProviderModels, useProviders } from "../../providers/api";
import { useResources } from "../../resources/api";
import { QuickModel } from "./quick-model";

const DEFAULT_INSTRUCTIONS = "You are a careful assistant. Use only the tools and resources you have been given, and say what you did.";

/** Read-only tools that fit the kinds of resources that exist or can be created. Empty until resources/templates are known. */
export function defaultToolKeys(tools: readonly ToolSummary[], resources: readonly Pick<ResourceSummary, "type">[], templates: readonly EnvironmentTemplate[]): string[] {
  const types = new Set<string>([...resources.map((r) => r.type), ...templates.flatMap((t) => t.manifest.exposes.map((e) => e.type))]);
  return tools.filter((t) => t.enabled && t.kind === "resource" && t.capability?.access === "read" && t.resourceType !== null && types.has(t.resourceType)).map((t) => t.key);
}

/**
 * Minimal agent: a name and a model. Everything else is defaulted (short instructions, no memory, default limits). Tools are the READ-ONLY
 * ones that fit the kinds of resources that exist or can be created: the platform refuses a task while an assigned tool has no covering
 * grant, and a new line pre-selects exactly the read-only capabilities, so the defaults line up. A tool never grants access to anything
 * (grants are the lines on the canvas); write tools are added in Advanced / the agent card.
 * When no model connection is valid yet, the "Connect a model" step comes first, inline.
 */
export function QuickAgent({ existingCount, onDone, onCancel, onAdvanced }: { existingCount: number; onDone: (agent: Agent) => void; onCancel: () => void; onAdvanced: () => void }) {
  const providers = useProviders();
  const tools = useTools();
  const resources = useResources();
  const templates = useEnvironmentTemplates();
  const save = useSaveAgent();
  const [name, setName] = useState(`Agent ${String(existingCount + 1)}`);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);

  const valid = useMemo(() => (providers.data ?? []).filter((p) => p.status === "valid"), [providers.data]);
  const chosenProvider = providerId ?? valid[0]?.id ?? null;
  const models = useProviderModels(chosenProvider);
  const available = (models.data ?? []).filter((m) => m.available);
  const chosenModel = modelId ?? available[0]?.modelId ?? null;

  const toolKeys = useMemo(() => defaultToolKeys(tools.data ?? [], resources.data ?? [], templates.data ?? []), [tools.data, resources.data, templates.data]);

  // toolKeys depends on all of these: creating before they load would make an agent with no tools (it could only answer in text)
  if (providers.isPending || tools.isPending || resources.isPending || templates.isPending) return <LoadingState label="Loading…" />;
  if (providers.isError) return <ErrorState error={providers.error} onRetry={() => void providers.refetch()} />;
  if (valid.length === 0) {
    return (
      <div className="flex flex-col gap-3" data-testid="quick-agent">
        <p className="text-sm">An agent needs a model to think with. Connect one first — it takes a moment.</p>
        <QuickModel
          onDone={(p) => {
            setProviderId(p.id);
          }}
          onCancel={onCancel}
        />
      </div>
    );
  }
  const trimmed = name.trim();
  const create = (): void => {
    const parsed = AgentCreateSchema.safeParse({ name: trimmed, instructions: DEFAULT_INSTRUCTIONS, providerCredentialId: chosenProvider, modelId: chosenModel, modelSettings: ModelSettingsSchema.parse({}), memoryMode: "none", limits: LimitsSchema.parse({}), toolKeys });
    if (!parsed.success) return;
    save.mutate({ create: parsed.data }, { onSuccess: onDone });
  };
  return (
    <form
      className="flex flex-col gap-3"
      aria-label="New agent"
      data-testid="quick-agent"
      onSubmit={(e) => {
        e.preventDefault();
        create();
      }}
    >
      <h3 className="text-[length:var(--nx-text-lg)]">New agent</h3>
      <label className="flex flex-col gap-1 text-sm">
        Name
        <input value={name} onChange={(e) => { setName(e.target.value); }} className="nx-field p-2" maxLength={80} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-sm">
          Model connection
          <select aria-label="Model connection" value={chosenProvider ?? ""} onChange={(e) => { setProviderId(e.target.value); setModelId(null); }} className="nx-field p-2">
            {valid.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Model
          <select aria-label="Model" value={chosenModel ?? ""} onChange={(e) => { setModelId(e.target.value); }} className="nx-field p-2" disabled={available.length === 0}>
            {available.length === 0 ? <option value="">— none yet —</option> : null}
            {available.map((m) => (
              <option key={m.id} value={m.modelId}>{m.displayName}</option>
            ))}
          </select>
        </label>
      </div>
      {save.isError ? <ErrorState error={save.error} title="Could not create the agent" /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onPress={onAdvanced}>Advanced…</Button>
        <Button variant="secondary" onPress={onCancel}>Cancel</Button>
        <Button type="submit" isDisabled={save.isPending || trimmed.length === 0}>Create agent</Button>
      </div>
    </form>
  );
}
