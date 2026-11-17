import { Button } from "@heroui/react";
import type { EnvironmentDetail, EnvironmentState, EnvironmentTemplate } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { QueryState } from "../../shared/ui/states";
import { useEnvironment, useEnvironmentAction } from "./api";
import { ConfirmDialog } from "./confirm-dialog";
import { EditEnvironmentDialog } from "./edit-dialog";
import { useEnvironmentLifecycle } from "./lifecycle-controls";
import { EnvironmentLogs } from "./logs";
import { memoryLabel, resolutionLabel, utilizationGauges } from "./model";

export const STATUS_TONE: Record<EnvironmentState, "success" | "danger" | "warning" | "neutral"> = {
  running: "success",
  failed: "danger",
  creating: "warning",
  starting: "warning",
  restarting: "warning",
  stopping: "warning",
  deleting: "warning",
  stopped: "neutral",
};

const RESOURCE_TONE: Record<string, "success" | "danger" | "warning" | "neutral"> = { available: "success", unavailable: "danger", disconnected: "warning", unauthorized: "warning" };

/** CPU and memory against the container's limits, or an explicit "unavailable" (FR-024). */
export function Utilization({ environment }: { environment: EnvironmentDetail }) {
  if (environment.status !== "running") return <p className="text-sm text-muted" data-testid="utilization-na">Utilization is shown while the environment is running.</p>;
  const gauges = utilizationGauges(environment.utilization, environment.cpuCores);
  if (!gauges) return <p className="text-sm" data-testid="utilization-unavailable">Utilization is unavailable: the runtime did not report it.</p>;
  return (
    <ul className="flex flex-col gap-3" aria-label="Utilization" data-testid="utilization">
      {gauges.map((g) => (
        <li key={g.label}>
          <div className="mb-1 flex justify-between text-sm"><span>{g.label}</span><span>{g.valueText}</span></div>
          <div role="meter" aria-label={g.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={g.percent} aria-valuetext={g.valueText} className="h-2 w-full overflow-hidden rounded-full bg-content2">
            <div className="h-full bg-accent" style={{ width: `${String(g.percent)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Pure view of an environment: status and reason, parameters, utilization, exposed resources, who uses it. */
export function EnvironmentOverview({ environment }: { environment: EnvironmentDetail }) {
  return (
    <div className="flex flex-col gap-5" data-testid="environment-detail">
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={STATUS_TONE[environment.status]}>{environment.status}</Chip>
        <span className="text-sm text-muted">
          {environment.templateKey} · {environment.cpuCores} CPU · {memoryLabel(environment.memoryMb)} · {resolutionLabel(environment.resolution)}
        </span>
      </div>
      {environment.statusReason ? <p role={environment.status === "failed" ? "alert" : "status"} className={`text-sm ${environment.status === "failed" ? "border-l-4 border-danger pl-2 text-foreground" : ""}`} data-testid="status-reason">{environment.statusReason}</p> : null}
      {environment.paramsPending ? <p className="text-sm" data-testid="params-pending">New CPU, memory or resolution values are saved and apply the next time the environment starts.</p> : null}

      <section aria-labelledby="env-util"><h3 id="env-util" className="mb-2 text-base font-semibold">Utilization</h3><Utilization environment={environment} /></section>

      <section aria-labelledby="env-resources">
        <h3 id="env-resources" className="mb-2 text-base font-semibold">Resources</h3>
        {environment.resources.length === 0 ? (
          <p className="text-sm text-muted" data-testid="no-resources">{environment.status === "failed" ? "None were registered because the environment failed." : "They appear here once the environment has started."}</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Resources of this environment">
            {environment.resources.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 text-sm" data-testid="env-resource">
                <span>{r.name} <span className="text-muted">({r.type})</span></span>
                <Chip tone={RESOURCE_TONE[r.status] ?? "neutral"}>{r.status}</Chip>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="env-use">
        <h3 id="env-use" className="mb-2 text-base font-semibold">In use</h3>
        {environment.activeExecutions.length === 0 ? (
          <p className="text-sm text-muted">No task is using this environment.</p>
        ) : (
          <ul className="flex flex-col gap-1" aria-label="Tasks using this environment" data-testid="active-executions">
            {environment.activeExecutions.map((e) => (
              <li key={e.id} className="text-sm"><Link to="/executions/$executionId" params={{ executionId: e.id }} className="underline">{e.agentName}</Link></li>
            ))}
          </ul>
        )}
        {environment.agentsWithAccess.length > 0 ? <p className="mt-2 text-sm text-muted">Agents with access: {environment.agentsWithAccess.map((a) => a.name).join(", ")}.</p> : null}
      </section>
    </div>
  );
}

/** The full environment dialog: overview, logs and every lifecycle action with its confirmation. */
export function EnvironmentDetailDialog({ environmentId, template, onClose }: { environmentId: string | null; template: EnvironmentTemplate | undefined; onClose: () => void }) {
  const query = useEnvironment(environmentId);
  const start = useEnvironmentAction("start");
  const [editing, setEditing] = useState(false);
  const life = useEnvironmentLifecycle(environmentId ?? "", onClose);
  const env = query.data;
  const canStart = env !== undefined && (env.status === "stopped" || env.status === "failed");
  const canStopOrRestart = env?.status === "running";
  const canEditOrDelete = env !== undefined && ["running", "stopped", "failed"].includes(env.status);
  return (
    <>
      <Dialog open={environmentId !== null} wide title={env?.name ?? "Environment"} onClose={onClose}>
        <QueryState query={query} loadingLabel="Loading environment…" isEmpty={() => false} empty={{ title: "" }}>
          {(e) => (
            <div className="flex flex-col gap-5">
              <EnvironmentOverview environment={e} />
              <EnvironmentLogs environmentId={e.id} />
            </div>
          )}
        </QueryState>
        {life.error ? <p role="alert" className="mt-3 text-sm border-l-4 border-danger pl-2 text-foreground">{life.error instanceof Error ? life.error.message : "The action failed."}</p> : null}
        {start.isError ? <p role="alert" className="mt-3 text-sm border-l-4 border-danger pl-2 text-foreground">{start.error.message}</p> : null}
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {canStart ? <Button size="sm" isDisabled={start.isPending} onPress={() => { start.mutate(env.id); }}>Start</Button> : null}
          {canStopOrRestart ? <Button size="sm" variant="secondary" isDisabled={life.busy} onPress={() => { life.request("stop"); }}>Stop</Button> : null}
          {canStopOrRestart ? <Button size="sm" variant="secondary" isDisabled={life.busy} onPress={() => { life.request("restart"); }}>Restart</Button> : null}
          {canEditOrDelete ? <Button size="sm" variant="secondary" onPress={() => { setEditing(true); }}>Edit</Button> : null}
          {canEditOrDelete ? <Button size="sm" variant="danger-soft" isDisabled={life.busy} onPress={() => { life.request("delete"); }}>Delete</Button> : null}
          <Button size="sm" variant="secondary" onPress={onClose}>Close</Button>
        </div>
      </Dialog>
      {env ? <EditEnvironmentDialog open={editing} environment={env} template={template} onClose={() => { setEditing(false); }} /> : null}
      {env ? (
        <ConfirmDialog
          open={life.pending !== null}
          action={life.pending?.action ?? "stop"}
          environmentName={env.name}
          confirmation={life.pending?.confirmation}
          agentsWithAccess={env.agentsWithAccess.map((a) => a.name)}
          busy={life.busy}
          error={life.dialogError}
          onConfirm={life.confirm}
          onCancel={life.cancel}
        />
      ) : null}
    </>
  );
}
