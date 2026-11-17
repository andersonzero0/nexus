import { Button } from "@heroui/react";
import type { ResourceStatus, ResourceSummary } from "@nexus/contracts";
import { useState } from "react";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { GrantDialog, type EditableGrant } from "../permissions/grant-dialog";
import { PageLayout, QueryState } from "../../shared/ui/states";
import { useEnvironments } from "../environments/api";
import { useResources, useResourcesLive } from "./api";
import { NO_FILTERS, ResourceFilters, filterResources, type ResourceFilterValues } from "./filters";
import { DeleteResourceDialog, ManualResourceDialog } from "./manual-form";
import { ResourceDetailView } from "./resource-detail";

const STATUS_TONE: Record<ResourceStatus, "success" | "danger" | "warning" | "neutral"> = {
  available: "success",
  unavailable: "danger",
  disconnected: "warning",
  unauthorized: "warning",
};

const ORIGIN_LABEL: Record<ResourceSummary["originKind"], string> = { environment: "Environment", host: "This computer", integration: "Integration", manual: "Manual" };

function ResourceRow({ resource, onOpen, onEdit, onDelete }: { resource: ResourceSummary; onOpen: () => void; onEdit: () => void; onDelete: () => void }) {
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
        {resource.originKind === "manual" ? <Button size="sm" variant="secondary" onPress={onEdit}>Edit</Button> : null}
        {resource.originKind === "manual" ? <Button size="sm" variant="danger-soft" onPress={onDelete}>Delete</Button> : null}
      </div>
    </li>
  );
}

export function ResourcesPage() {
  useResourcesLive();
  const resources = useResources();
  const [open, setOpen] = useState<ResourceSummary | null>(null);
  const [grant, setGrant] = useState<{ existing?: EditableGrant } | null>(null);
  const [filters, setFilters] = useState<ResourceFilterValues>(NO_FILTERS);
  const [registering, setRegistering] = useState<{ existing?: ResourceSummary } | null>(null);
  const [deleting, setDeleting] = useState<ResourceSummary | null>(null);
  const environments = useEnvironments();
  return (
    <PageLayout
      title="Resources"
      description="Everything agents can be given access to: desktops, browsers, terminals, files and other capabilities."
      actions={<Button onPress={() => { setRegistering({}); }}>Register a resource</Button>}
    >
      <QueryState
        query={resources}
        isEmpty={(items) => items.length === 0}
        empty={{ title: "No resources yet", description: "Resources appear here when you create an environment.", action: <Button onPress={() => { setRegistering({}); }}>Register a resource</Button> }}
        loadingLabel="Loading resources…"
      >
        {(items) => {
          const shown = filterResources(items, filters);
          return (
            <>
              <ResourceFilters value={filters} onChange={setFilters} shown={shown.length} total={items.length} />
              {shown.length === 0 ? (
                <p className="text-sm text-muted" data-testid="no-matches">No resource matches these filters.</p>
              ) : (
                <ul className="flex flex-col gap-3" aria-label="Resources">
                  {shown.map((r) => (
                    <ResourceRow key={r.id} resource={r} onOpen={() => { setOpen(r); }} onEdit={() => { setRegistering({ existing: r }); }} onDelete={() => { setDeleting(r); }} />
                  ))}
                </ul>
              )}
            </>
          );
        }}
      </QueryState>
      <Dialog open={!!open} wide title={open?.name ?? ""} onClose={() => { setOpen(null); setGrant(null); }}>
        {open ? <ResourceDetailView resourceId={open.id} onGrant={() => { setGrant({}); }} onEdit={(existing) => { setGrant({ existing }); }} /> : null}
        <div className="mt-4 flex justify-end"><Button variant="secondary" onPress={() => { setOpen(null); setGrant(null); }}>Close</Button></div>
      </Dialog>
      <ManualResourceDialog key={registering?.existing?.id ?? "new"} open={registering !== null} existing={registering?.existing} environments={(environments.data ?? []).filter((e) => e.status !== "deleting")} onClose={() => { setRegistering(null); }} />
      <DeleteResourceDialog resource={deleting} onClose={() => { setDeleting(null); }} />
      <GrantDialog open={grant !== null && open !== null} resourceId={open?.id ?? ""} {...(grant?.existing ? { existing: grant.existing } : {})} onClose={() => { setGrant(null); }} />
    </PageLayout>
  );
}
