import { Button } from "@heroui/react";
import type { ResourceStatus, ResourceSummary } from "@nexus/contracts";
import { useState } from "react";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { GrantDialog, type EditableGrant } from "../permissions/grant-dialog";
import { PageLayout, QueryState } from "../../shared/ui/states";
import { useResources, useResourcesLive } from "./api";
import { ResourceDetailView } from "./resource-detail";

const STATUS_TONE: Record<ResourceStatus, "success" | "danger" | "warning" | "neutral"> = {
  available: "success",
  unavailable: "danger",
  disconnected: "warning",
  unauthorized: "warning",
};

const ORIGIN_LABEL: Record<ResourceSummary["originKind"], string> = { environment: "Environment", host: "This computer", integration: "Integration", manual: "Manual" };

function ResourceRow({ resource, onOpen }: { resource: ResourceSummary; onOpen: () => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-md)] border border-separator p-4" data-testid="resource-row">
      <div>
        <p className="font-medium">{resource.name}</p>
        <p className="text-sm text-muted">
          {resource.type} · {ORIGIN_LABEL[resource.originKind]} · {resource.exclusive ? "one user at a time" : "shared"} · {resource.agentCount} {resource.agentCount === 1 ? "agent" : "agents"}
        </p>
        <p className="text-sm text-muted">Capabilities: {resource.capabilities.length > 0 ? resource.capabilities.join(", ") : "none"}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={STATUS_TONE[resource.status]}>{resource.status}</Chip>
        <Button size="sm" variant="secondary" onPress={onOpen}>Access</Button>
      </div>
    </li>
  );
}

export function ResourcesPage() {
  useResourcesLive();
  const resources = useResources();
  const [open, setOpen] = useState<ResourceSummary | null>(null);
  const [grant, setGrant] = useState<{ existing?: EditableGrant } | null>(null);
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
              <ResourceRow key={r.id} resource={r} onOpen={() => { setOpen(r); }} />
            ))}
          </ul>
        )}
      </QueryState>
      <Dialog open={!!open} wide title={open?.name ?? ""} onClose={() => { setOpen(null); setGrant(null); }}>
        {open ? <ResourceDetailView resourceId={open.id} onGrant={() => { setGrant({}); }} onEdit={(existing) => { setGrant({ existing }); }} /> : null}
        <div className="mt-4 flex justify-end"><Button variant="secondary" onPress={() => { setOpen(null); setGrant(null); }}>Close</Button></div>
      </Dialog>
      <GrantDialog open={grant !== null && open !== null} resourceId={open?.id ?? ""} {...(grant?.existing ? { existing: grant.existing } : {})} onClose={() => { setGrant(null); }} />
    </PageLayout>
  );
}
