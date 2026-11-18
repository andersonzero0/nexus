import { useControlLease, useResource } from "../../resources/api";
import { useWorkspaceActions } from "../actions";
import type { EnvironmentBlock } from "../model/types";

/** "You are in control" with a hand-back action, on the machine block itself — also after the panel is closed or the canvas was left. */
export function ControlBanner({ block }: { block: EnvironmentBlock }) {
  const desktop = block.ports.find((p) => p.type === "desktop");
  const resource = useResource(desktop?.resourceId ?? null);
  const { release } = useControlLease(desktop?.resourceId ?? "");
  const { stale } = useWorkspaceActions();
  if (!desktop || !resource.data?.heldByUser) return null;
  return (
    <div className="nx-control-banner nodrag nopan" data-testid="control-banner" role="status">
      <span>You are in control</span>
      <button type="button" className="nx-machine-action" disabled={release.isPending || stale} onClick={() => { release.mutate(); }}>
        Hand back to the agent
      </button>
    </div>
  );
}
