import { Button } from "@heroui/react";
import { ErrorState } from "../../shared/ui/states";
import { useControlLease, useResource } from "../resources/api";

export interface TakeControlState {
  /** The user holds the take-control lease right now (possibly taken from another tab). */
  readonly held: boolean;
  /** The controls are available: the desktop resource exists and is up. */
  readonly canControl: boolean;
}

export function useTakeControlState(desktopResourceId: string | null): TakeControlState {
  const resource = useResource(desktopResourceId);
  return { held: resource.data?.heldByUser ?? false, canControl: resource.data?.status === "available" };
}

/**
 * Take-control / hand-back (FR-048/049). Shown only when the user may actually control the desktop (the resource is up);
 * handovers show up in the timeline as `resource.control_taken|returned` entries.
 */
export function TakeControlBar({ desktopResourceId, state }: { desktopResourceId: string; state: TakeControlState }) {
  const { take, release } = useControlLease(desktopResourceId);
  if (!state.canControl && !state.held) return null;
  const error = take.error ?? release.error;
  return (
    <div className="flex flex-col gap-2" data-testid="take-control">
      <div className="flex flex-wrap items-center gap-3">
        {state.held ? (
          <>
            <p role="status" className="text-sm font-medium">You are in control. Agent actions on this desktop are on hold.</p>
            <Button size="sm" variant="primary" isDisabled={release.isPending} onPress={() => { release.mutate(); }}>
              Hand back to the agent
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="secondary" isDisabled={take.isPending} onPress={() => { take.mutate(); }}>
              Take control
            </Button>
            <p className="text-sm text-[var(--nx-ink-2)]">Agent actions on this desktop pause while you control it.</p>
          </>
        )}
      </div>
      {error ? <ErrorState error={error} title={state.held ? "Could not hand control back" : "Could not take control"} /> : null}
    </div>
  );
}
