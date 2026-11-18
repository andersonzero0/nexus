import { Button } from "@heroui/react";
import type { ProviderDeleteResult } from "@nexus/contracts";
import { useState } from "react";
import { PageLayout, QueryState, SuccessState } from "../../shared/ui/states";
import { useProviders } from "./api";
import { AddProviderDialog, ProviderRow } from "./provider-forms";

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
        empty={{ companion: "providers", title: "No providers yet", description: "Add a model provider to let agents think.", action: <Button onPress={() => { setAdding(true); }}>Add provider</Button> }}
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
