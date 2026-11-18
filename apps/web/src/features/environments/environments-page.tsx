import { Button } from "@heroui/react";
import type { EnvironmentSummary } from "@nexus/contracts";
import { useState } from "react";
import { PageLayout, QueryState } from "../../shared/ui/states";
import { useEnvironmentAction, useEnvironments, useEnvironmentTemplates, useEnvironmentsLive } from "./api";
import { CreateEnvironmentDialog } from "./create-dialog";
export { buildCreateBody, type CreateFormValues } from "./create-dialog";
import { ConfirmDialog } from "./confirm-dialog";
import { EnvironmentDetailDialog } from "./detail";
import { useEnvironmentLifecycle } from "./lifecycle-controls";
import { memoryLabel, resolutionLabel } from "./model";
import { StatusMark } from "../../shared/ui/status-mark";

function EnvironmentRow({ environment, onOpen }: { environment: EnvironmentSummary; onOpen: () => void }) {
  const start = useEnvironmentAction("start");
  const life = useEnvironmentLifecycle(environment.id);
  const canStart = environment.status === "stopped" || environment.status === "failed";
  const canStop = environment.status === "running";
  const error = start.error ?? life.error;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 nx-card p-4" data-testid="environment-row">
      <div>
        <p className="font-medium">{environment.name}</p>
        <p className="text-sm text-[var(--nx-ink-2)]">
          {environment.templateKey} · {environment.cpuCores} CPU · {memoryLabel(environment.memoryMb)} · {resolutionLabel(environment.resolution)} · {environment.resourceCount} resources
          {environment.paramsPending ? " · new settings apply on next start" : ""}
        </p>
        {environment.statusReason ? <p className="text-sm border-l-4 border-[var(--nx-status-danger)] pl-2 text-[var(--nx-ink-1)]">{environment.statusReason}</p> : null}
        {error ? <p role="alert" className="text-sm border-l-4 border-[var(--nx-status-danger)] pl-2 text-[var(--nx-ink-1)]">{error instanceof Error ? error.message : "The action failed."}</p> : null}
      </div>
      <div className="flex items-center gap-2">
        <StatusMark domain="environment" value={environment.status} reason={environment.statusReason} />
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
        empty={{ companion: "environments", title: "No environments yet", description: "Create an environment to give agents a desktop and a browser.", action: <Button onPress={() => { setCreating(true); }}>New environment</Button> }}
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
