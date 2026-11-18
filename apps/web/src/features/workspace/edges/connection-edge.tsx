import { BaseEdge, EdgeLabelRenderer, getBezierPath, type Edge, type EdgeProps } from "@xyflow/react";
import { memo } from "react";
import { ApprovalIcon } from "../../../shared/ui/icons";
import type { Connection } from "../model/bundles";

export type ConnectionEdgeData = { connection: Connection; onOpen?: (key: string) => void } & Record<string, unknown>;
export type ConnectionEdge = Edge<ConnectionEdgeData, "connection">;

/**
 * One line = one bundle of active grants (an agent on a whole machine, or on one standalone resource). Drawn only from server data.
 * States: active; unavailable/partly unavailable = dashed; busy = a pulse (static under reduced motion); approval = mark on the label.
 */
function ConnectionEdgeView({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }: EdgeProps<ConnectionEdge>) {
  const c = data?.connection;
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  if (!c) return null;
  const dashed = c.state === "unavailable" || c.state === "partly_unavailable";
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        interactionWidth={24}
        className={`nx-edge ${c.state === "busy" ? "nx-edge-busy" : ""}`}
        style={{ stroke: selected || c.state === "busy" ? "var(--nx-edge-active)" : dashed ? "var(--nx-edge-unavailable)" : "var(--nx-edge)", strokeWidth: selected ? 3 : 2, strokeDasharray: dashed ? "6 5" : undefined }}
      />
      <EdgeLabelRenderer>
        <button
          type="button"
          className="nx-edge-label nodrag nopan"
          data-testid="edge-connection"
          data-connection={c.key}
          data-agent={c.agentId}
          data-target-kind={c.target.kind}
          data-target={c.target.kind === "environment" ? c.target.environmentId : c.target.resourceId}
          data-state={c.state}
          aria-label={c.a11yLabel}
          style={{ transform: `translate(-50%, -50%) translate(${String(labelX)}px, ${String(labelY)}px)` }}
          onClick={() => {
            data.onOpen?.(c.key);
          }}
        >
          {c.asksApproval ? <ApprovalIcon size="sm" /> : null}
          <span>{c.label}</span>
          {c.state === "unavailable" || c.state === "partly_unavailable" ? <span className="nx-edge-state">{c.state === "unavailable" ? "unavailable" : "partly unavailable"}</span> : null}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}
export const ConnectionEdgeComponent = memo(ConnectionEdgeView);
