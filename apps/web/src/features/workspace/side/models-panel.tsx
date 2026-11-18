import { Button } from "@heroui/react";
import type { ProviderCredential, ProviderDeleteResult } from "@nexus/contracts";
import { useState } from "react";
import { QueryState, SuccessState } from "../../../shared/ui/states";
import { useProviders } from "../../providers/api";
import { AddProviderDialog, EditProviderDialog, ModelList, ProviderRow } from "../../providers/provider-forms";

/** Model connections, managed without leaving the canvas: list, add, verify, edit, remove, refresh models, set prices (FR-051). */
export function ModelsPanel() {
  const providers = useProviders();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ProviderCredential | null>(null);
  const [deleted, setDeleted] = useState<{ label: string; result: ProviderDeleteResult } | null>(null);
  return (
    <>
      <h2 className="text-[length:var(--nx-text-xl)]">Model connections</h2>
      <p className="text-sm text-[var(--nx-ink-2)]">What agents use to think. Secrets are write-only and stay on this machine.</p>
      <div>
        <Button size="sm" onPress={() => { setAdding(true); }}>Add a model connection</Button>
      </div>
      {deleted ? (
        <SuccessState
          title={`Deleted “${deleted.label}”`}
          description={deleted.result.affectedAgents.length > 0 ? `Affected agents: ${deleted.result.affectedAgents.map((a) => a.name).join(", ")}` : "No agents were using it."}
        />
      ) : null}
      <QueryState query={providers} isEmpty={(items) => items.length === 0} empty={{ title: "No model connections yet", description: "Add one to let agents think." }} loadingLabel="Loading model connections…">
        {(items) => (
          <div role="group" className="flex flex-col gap-3" aria-label="Model connections">
            {items.map((p) => (
              <div key={p.id} className="flex flex-col gap-2">
                <ul aria-label={p.label}>
                  <ProviderRow provider={p} onDeleted={(result, label) => { setDeleted({ result, label }); }} onEdit={setEditing} />
                </ul>
                <details>
                  <summary className="cursor-pointer text-sm">Models and prices</summary>
                  <div className="mt-2">
                    <ModelList provider={p} />
                  </div>
                </details>
              </div>
            ))}
          </div>
        )}
      </QueryState>
      <AddProviderDialog open={adding} onClose={() => { setAdding(false); }} />
      <EditProviderDialog provider={editing} onClose={() => { setEditing(null); }} />
    </>
  );
}
