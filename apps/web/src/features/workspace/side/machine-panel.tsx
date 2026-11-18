import { Button } from "@heroui/react";
import { useState } from "react";
import { ErrorState } from "../../../shared/ui/states";
import { StatusMark } from "../../../shared/ui/status-mark";
import { useEnvironment } from "../../environments/api";
import { memoryLabel, resolutionLabel } from "../../environments/model";
import { DeleteResourceDialog, ManualResourceDialog } from "../../resources/manual-form";
import { useEnvironments } from "../../environments/api";
import { useResources } from "../../resources/api";
import { QuickResource } from "../create/quick-resource";
import type { EnvironmentBlock } from "../model/types";
import { ApprovalSettings } from "./approval-settings";
import { EnvironmentLogs } from "../../environments/logs";
import { LiveView } from "../../monitor/live-view";
import { MachineControls } from "../nodes/machine-controls";
import { MachineActivity } from "./machine-activity";
import { Tabs } from "./tabs";
import type { ResourceSummary } from "@nexus/contracts";

/** The machine panel: details and approvals (US10); US4 adds lifecycle controls here and US9 the live screen and agent steps. */
export function MachinePanel({ block }: { block: EnvironmentBlock }) {
  const detail = useEnvironment(block.id);
  const environments = useEnvironments();
  const resources = useResources();
  // a running machine opens on its screen: one action from the block to the live view (SC-013)
  const [tab, setTab] = useState(block.status === "running" ? "screen" : "details");
  const [adding, setAdding] = useState(false);
  const [editingResource, setEditingResource] = useState<ResourceSummary | null>(null);
  const [deletingResource, setDeletingResource] = useState<ResourceSummary | null>(null);
  const env = detail.data;
  const own = (resources.data ?? []).filter((r) => r.originId === block.id);

  const details = (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusMark domain="environment" value={block.status} reason={block.statusReason} />
      </div>
      {block.status === "failed" && block.statusReason ? <p role="alert" className="border-l-4 border-[var(--nx-status-danger)] pl-2 text-sm">{block.statusReason}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" aria-label="Machine details">
        <dt className="text-[var(--nx-ink-2)]">System</dt>
        <dd data-testid="machine-os">{block.os}</dd>
        <dt className="text-[var(--nx-ink-2)]">CPU</dt>
        <dd>{block.cpuCores} {block.cpuCores === 1 ? "core" : "cores"}</dd>
        <dt className="text-[var(--nx-ink-2)]">Memory</dt>
        <dd>{memoryLabel(block.memoryMb)}</dd>
        {env ? (
          <>
            <dt className="text-[var(--nx-ink-2)]">Screen</dt>
            <dd>{resolutionLabel(env.resolution)}</dd>
          </>
        ) : null}
      </dl>
      <section aria-label="Resources" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Resources</h3>
          {block.status === "running" || own.length > 0 ? (
            <Button size="sm" variant="secondary" onPress={() => { setAdding(true); }}>Add resource</Button>
          ) : null}
        </div>
        {adding ? (
          <div className="nx-card p-3">
            <QuickResource environmentId={block.id} environmentName={block.name} onDone={() => { setAdding(false); }} onCancel={() => { setAdding(false); }} />
          </div>
        ) : null}
        {own.length === 0 ? (
          <p className="text-sm text-[var(--nx-ink-2)]">{block.status === "failed" ? "None were registered because the machine failed." : "They appear here once the machine has started."}</p>
        ) : (
          <ul className="flex flex-col gap-1" aria-label={`Resources of ${block.name}`}>
            {own.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="machine-resource" data-id={r.id}>
                <span>{r.name} <span className="text-[var(--nx-ink-2)]">({r.type})</span></span>
                <span className="flex items-center gap-1">
                  <StatusMark domain="resource" value={r.status} size="sm" />
                  {r.originKind === "manual" ? (
                    <>
                      <Button size="sm" variant="ghost" onPress={() => { setEditingResource(r); }}>Edit</Button>
                      <Button size="sm" variant="ghost" onPress={() => { setDeletingResource(r); }}>Delete</Button>
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Agents with access" className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">Agents with access</h3>
        {detail.isError ? <ErrorState error={detail.error} onRetry={() => void detail.refetch()} /> : null}
        <p className="text-sm text-[var(--nx-ink-2)]">{env ? (env.agentsWithAccess.length > 0 ? env.agentsWithAccess.map((a) => a.name).join(", ") : "No agent has access yet. Draw a line from an agent to this machine.") : "Loading…"}</p>
      </section>
      <MachineControls block={block} />
    </>
  );

  const desktop = block.ports.find((p) => p.type === "desktop");
  const screen =
    block.status === "running" ? (
      <LiveView environmentId={block.id} desktopResourceId={desktop?.resourceId ?? null} input={null} resolution={env?.resolution ?? null} />
    ) : (
      <div className="flex flex-col gap-3" data-testid="machine-screen-off">
        <StatusMark domain="environment" value={block.status} reason={block.statusReason} />
        <p className="text-sm">
          {block.status === "stopped" ? "Stopped." : block.status === "failed" ? "The machine failed." : "The machine is not running."} There is no screen to show until it runs.
        </p>
        {block.statusReason ? <p className="border-l-4 border-[var(--nx-status-danger)] pl-2 text-sm">{block.statusReason}</p> : null}
        <MachineControls block={block} />
      </div>
    );

  const approvals = (
    <>
      <p className="text-sm text-[var(--nx-ink-2)]">Choose which actions on this machine need your OK. An unanswered request is always treated as a rejection.</p>
      {own.length === 0 ? <p className="text-sm text-[var(--nx-ink-2)]">No resources yet.</p> : own.map((r) => <ApprovalSettings key={r.id} resource={r} />)}
    </>
  );

  return (
    <>
      <h2 className="text-[length:var(--nx-text-xl)]">{block.name}</h2>
      <Tabs
        label={`${block.name} sections`}
        active={tab}
        onChange={setTab}
        tabs={[
          { id: "screen", label: "Screen", content: screen },
          { id: "details", label: "Details", content: details },
          { id: "activity", label: "Activity", content: <MachineActivity block={block} activeExecutions={env?.activeExecutions ?? []} /> },
          { id: "logs", label: "Logs", content: <EnvironmentLogs environmentId={block.id} /> },
          { id: "approvals", label: "Approvals", content: approvals },
        ]}
      />
      <ManualResourceDialog open={editingResource !== null} existing={editingResource ?? undefined} environments={environments.data ?? []} onClose={() => { setEditingResource(null); }} />
      <DeleteResourceDialog resource={deletingResource} onClose={() => { setDeletingResource(null); }} />
    </>
  );
}
