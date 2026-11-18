import type { ExecutionDetail, ExecutionEvent, ExecutionState } from "@nexus/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "../../shared/ui/states";
import { ApprovalPanel } from "./approval-panel";
import { useEnvironments } from "../environments/api";
import { Timeline } from "../executions/timeline";
import { useResources, useResourcesLive } from "../resources/api";
import { captureKeys, useExecutionCaptures } from "./api";
import { CaptureStrip, CaptureView } from "./capture-strip";
import { NO_SELECTION, selectCapture, selectEvent, type Selection } from "./correlation";
import { LiveView } from "./live-view";
import { useBackfillOnReconnect } from "./reconnect";
import { inUseLabel, latestInput, visualTarget } from "./monitor-model";

const ACTIVE: readonly ExecutionState[] = ["queued", "initializing", "running", "waiting_for_approval", "paused"];

/**
 * Live Monitor core (FR-043..FR-047): timeline pane and, only when the execution used a visual resource, the visual pane
 * (live view while the run is active, stored captures otherwise). With no visual resource the timeline takes the full
 * width (US2-AS5). State and activity are announced by the execution header above, not repeated here.
 */
export function Monitor({ detail, events }: { detail: ExecutionDetail; events: readonly ExecutionEvent[] }) {
  useResourcesLive();
  useBackfillOnReconnect(detail.id);
  const qc = useQueryClient();
  const resources = useResources();
  const environments = useEnvironments();
  const captures = useExecutionCaptures(detail.id);
  const [selection, setSelection] = useState<Selection>(NO_SELECTION);

  const resourceList = resources.data ?? [];
  const target = visualTarget(detail.resourceScope, events, resourceList);
  const inUse = inUseLabel(events, resourceList);
  const environment = target ? environments.data?.find((e) => e.id === target.environmentId) : undefined;
  const active = ACTIVE.includes(detail.state);

  const captureCount = useMemo(() => events.filter((e) => e.type === "visual.captured").length, [events]);
  useEffect(() => {
    if (captureCount > 0) void qc.invalidateQueries({ queryKey: captureKeys.list(detail.id) });
  }, [captureCount, detail.id, qc]);

  const list = useMemo(() => [...(captures.data ?? [])].sort((a, b) => (a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : 0)), [captures.data]);
  const selected = list.find((c) => c.id === selection.captureId);
  const newest = list[list.length - 1];
  const shown = selected ?? (active ? undefined : newest);

  return (
    <div className="flex flex-col gap-4" data-testid="monitor" data-layout={target ? "split" : "timeline-only"}>
      {detail.state === "waiting_for_approval" || detail.pendingApprovals.length > 0 ? <ApprovalPanel executionId={detail.id} /> : null}
      {inUse ? (
        <p data-testid="in-use" className="w-fit rounded-full border border-[var(--nx-line)] px-2 py-0.5 text-sm">
          In use: {inUse}
        </p>
      ) : null}
      <div className={target ? "grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : ""}>
        <section aria-label="Timeline" data-pane="timeline" className="min-w-0">
          {events.length === 0 ? (
            <p className="text-[var(--nx-ink-2)]">No activity yet. Events appear here as the agent works.</p>
          ) : (
            <Timeline events={events} selectable={target ? { selection, onSelect: (e) => { setSelection(selectEvent(e, list)); } } : undefined} />
          )}
        </section>
        {target ? (
          <section aria-label="Visual" data-pane="visual" className="flex min-w-0 flex-col gap-3">
            {shown ? (
              <CaptureView capture={shown} onBack={active && selected ? () => { setSelection(NO_SELECTION); } : null} />
            ) : active ? (
              <LiveView environmentId={target.environmentId} desktopResourceId={target.desktopResourceId} input={latestInput(events, target.desktopResourceId)} resolution={environment?.resolution ?? null} />
            ) : (
              <EmptyState title="No captures recorded" description="This run finished without capturing the screen." />
            )}
            <CaptureStrip captures={list} selectedId={shown?.id ?? null} onSelect={(c) => { setSelection(selectCapture(c, events)); }} />
          </section>
        ) : null}
      </div>
    </div>
  );
}
