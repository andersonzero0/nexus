import type { ExecutionDetail, ExecutionEvent } from "@nexus/contracts";
import { useEnvironments } from "../environments/api";
import { useResources, useResourcesLive } from "../resources/api";
import { Timeline } from "../executions/timeline";
import { LiveView } from "./live-view";
import { inUseLabel, latestInput, visualTarget } from "./monitor-model";

/**
 * Live Monitor core (FR-043..FR-047): state/activity header, timeline pane and, only when the execution used a visual
 * resource, the visual pane. With no visual resource the timeline takes the full width (US2-AS5).
 */
export function Monitor({ detail, events }: { detail: ExecutionDetail; events: readonly ExecutionEvent[] }) {
  useResourcesLive();
  const resources = useResources();
  const environments = useEnvironments();
  const resourceList = resources.data ?? [];
  const target = visualTarget(detail.resourceScope, events, resourceList);
  const inUse = inUseLabel(events, resourceList);
  const environment = target ? environments.data?.find((e) => e.id === target.environmentId) : undefined;

  return (
    <div className="flex flex-col gap-4" data-testid="monitor" data-layout={target ? "split" : "timeline-only"}>
      {/* State and activity are already announced by the execution header above (one live region, not two). */}
      {inUse ? (
        <p data-testid="in-use" className="w-fit rounded-full border border-separator px-2 py-0.5 text-sm">
          In use: {inUse}
        </p>
      ) : null}
      <div className={target ? "grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : ""}>
        <section aria-label="Timeline" data-pane="timeline" className="min-w-0">
          {events.length === 0 ? <p className="text-muted">No activity yet. Events appear here as the agent works.</p> : <Timeline events={events} />}
        </section>
        {target ? (
          <section aria-label="Visual" data-pane="visual" className="min-w-0">
            <LiveView environmentId={target.environmentId} input={latestInput(events, target.desktopResourceId)} resolution={environment?.resolution ?? null} />
          </section>
        ) : null}
      </div>
    </div>
  );
}
