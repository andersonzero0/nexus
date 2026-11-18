import { Button } from "@heroui/react";
import { useState } from "react";
import { StatusMark } from "../../../shared/ui/status-mark";
import { useEnvironments } from "../../environments/api";
import { DeleteResourceDialog, ManualResourceDialog } from "../../resources/manual-form";
import { useResources } from "../../resources/api";
import type { ResourceBlock } from "../model/types";
import { ApprovalSettings } from "./approval-settings";
import { Tabs } from "./tabs";

/** A standalone resource (not part of a machine): details and its approval settings. */
export function ResourcePanel({ block }: { block: ResourceBlock }) {
  const resources = useResources();
  const environments = useEnvironments();
  const [tab, setTab] = useState("details");
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const resource = (resources.data ?? []).find((r) => r.id === block.id);
  const manual = block.originKind === "manual";
  return (
    <>
      <h2 className="text-[length:var(--nx-text-xl)]">{block.name}</h2>
      <Tabs
        label={`${block.name} sections`}
        active={tab}
        onChange={setTab}
        tabs={[
          {
            id: "details",
            label: "Details",
            content: (
              <>
                <StatusMark domain="resource" value={block.status} />
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-[var(--nx-ink-2)]">Type</dt>
                  <dd>{block.type}</dd>
                  <dt className="text-[var(--nx-ink-2)]">Origin</dt>
                  <dd>{block.originKind}</dd>
                  <dt className="text-[var(--nx-ink-2)]">Shared use</dt>
                  <dd>{block.exclusive ? "one agent at a time" : "several agents at once"}</dd>
                </dl>
                {manual && resource ? (
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" onPress={() => { setEditing(true); }}>Edit</Button>
                    <Button size="sm" variant="danger-soft" onPress={() => { setDeleting(true); }}>Delete…</Button>
                  </div>
                ) : null}
              </>
            ),
          },
          { id: "approvals", label: "Approvals", content: resource ? <ApprovalSettings resource={resource} /> : <p className="text-sm">Loading…</p> },
        ]}
      />
      <ManualResourceDialog open={editing} existing={resource} environments={environments.data ?? []} onClose={() => { setEditing(false); }} />
      <DeleteResourceDialog resource={deleting ? (resource ?? null) : null} onClose={() => { setDeleting(false); }} />
    </>
  );
}
