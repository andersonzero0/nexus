import { useStore } from "@xyflow/react";
import { ApprovalIcon } from "../../../shared/ui/icons";
import { useWorkspaceActions } from "../actions";
import type { PinGroup } from "../model/activity";

/**
 * An approval waiting on this agent or port (FR-023). It is prominent by construction: the attention colour plus the approval icon, a
 * count badge when several wait on the same place, and a constant on-screen size of at least 24 × 24 px at every zoom — the pin
 * scales by the inverse of the zoom (read here, so only pins re-render when zooming), so it stays readable in the overview. It sits above blocks and edges.
 */
export function ApprovalPin({ group, target }: { group: PinGroup; target: { kind: "agent" | "resource"; id: string } }) {
  const { openApprovals } = useWorkspaceActions();
  const zoom = useStore((st) => st.transform[2]);
  return (
    <button
      type="button"
      className="nx-pin nodrag nopan"
      style={{ transform: `scale(${String(1 / zoom)})` }}
      data-testid="approval-pin"
      data-id={target.id}
      aria-label={group.label}
      title={group.label}
      onClick={(e) => {
        e.stopPropagation();
        openApprovals(target);
      }}
    >
      <ApprovalIcon size="sm" />
      {group.count > 1 ? <span className="nx-pin-count" aria-hidden="true">{group.count}</span> : null}
    </button>
  );
}
