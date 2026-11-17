import type { ResourceStatus, ResourceSummary } from "@nexus/contracts";
import { Chip } from "../../shared/ui/dialog";
import { PageLayout, QueryState } from "../../shared/ui/states";
import { useResources, useResourcesLive } from "./api";

const STATUS_TONE: Record<ResourceStatus, "success" | "danger" | "warning" | "neutral"> = {
  available: "success",
  unavailable: "danger",
  disconnected: "warning",
  unauthorized: "warning",
};

const ORIGIN_LABEL: Record<ResourceSummary["originKind"], string> = { environment: "Environment", host: "This computer", integration: "Integration", manual: "Manual" };

function ResourceRow({ resource }: { resource: ResourceSummary }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-md)] border border-separator p-4" data-testid="resource-row">
      <div>
        <p className="font-medium">{resource.name}</p>
        <p className="text-sm text-muted">
          {resource.type} · {ORIGIN_LABEL[resource.originKind]} · {resource.exclusive ? "one user at a time" : "shared"} · {resource.agentCount} {resource.agentCount === 1 ? "agent" : "agents"}
        </p>
        <p className="text-sm text-muted">Capabilities: {resource.capabilities.length > 0 ? resource.capabilities.join(", ") : "none"}</p>
      </div>
      <Chip tone={STATUS_TONE[resource.status]}>{resource.status}</Chip>
    </li>
  );
}

export function ResourcesPage() {
  useResourcesLive();
  const resources = useResources();
  return (
    <PageLayout title="Resources" description="Everything agents can be given access to: desktops, browsers and other capabilities.">
      <QueryState
        query={resources}
        isEmpty={(items) => items.length === 0}
        empty={{ title: "No resources yet", description: "Resources appear here when you create an environment." }}
        loadingLabel="Loading resources…"
      >
        {(items) => (
          <ul className="flex flex-col gap-3" aria-label="Resources">
            {items.map((r) => (
              <ResourceRow key={r.id} resource={r} />
            ))}
          </ul>
        )}
      </QueryState>
    </PageLayout>
  );
}
