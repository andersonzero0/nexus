import { Button } from "@heroui/react";
import type { ExecutionDetail, ExecutionState } from "@nexus/contracts";
import { ErrorState } from "../../shared/ui/states";
import { usePauseExecution, useResumeExecution } from "../executions/api";

export interface PauseControl {
  /** What the user can do right now: `pause` / `resume`, or nothing. */
  readonly action: "pause" | "resume" | "none";
  /** The control exists but is disabled: say why (FR-049). */
  readonly disabled: boolean;
  readonly explanation: string | null;
  readonly pausing: boolean;
}

const ACTIVE: readonly ExecutionState[] = ["queued", "initializing", "running", "waiting_for_approval", "paused"];

/** Pure rule for the pause/resume buttons: enabled only when it can work, explained when it cannot (FR-017, FR-049). */
export function pauseControl(d: Pick<ExecutionDetail, "state" | "pauseSupported" | "pauseUnsupportedReason" | "pauseRequestedAt">): PauseControl {
  if (!ACTIVE.includes(d.state)) return { action: "none", disabled: true, explanation: null, pausing: false };
  if (d.state === "paused") return { action: "resume", disabled: false, explanation: "Paused at a step boundary. Nothing is running; its resources stay reserved for this task.", pausing: false };
  if (!d.pauseSupported) return { action: "pause", disabled: true, explanation: d.pauseUnsupportedReason ?? "This task cannot be paused. You can still cancel it.", pausing: false };
  if (d.state === "running") {
    return d.pauseRequestedAt
      ? { action: "resume", disabled: false, explanation: "Pausing: the agent stops at the end of its current step.", pausing: true }
      : { action: "pause", disabled: false, explanation: null, pausing: false };
  }
  if (d.state === "waiting_for_approval") return { action: "pause", disabled: true, explanation: "The task is already waiting for your approval; decide on it to continue.", pausing: false };
  return { action: "pause", disabled: true, explanation: "The task can be paused once it is running.", pausing: false };
}

/** Pause / resume next to Cancel in the Live Monitor (US4, FR-017). */
export function ExecutionControls({ detail }: { detail: ExecutionDetail }) {
  const pause = usePauseExecution(detail.id);
  const resume = useResumeExecution(detail.id);
  const c = pauseControl(detail);
  if (c.action === "none") return null;
  const error = pause.error ?? resume.error;
  return (
    <div className="flex flex-col gap-1" data-testid="execution-controls">
      <div className="flex flex-wrap items-center gap-3">
        {c.action === "pause" ? (
          <Button size="sm" variant="secondary" isDisabled={c.disabled || pause.isPending} onPress={() => { pause.mutate(); }}>Pause</Button>
        ) : (
          <Button size="sm" variant="secondary" isDisabled={resume.isPending} onPress={() => { resume.mutate(); }}>{c.pausing ? "Keep running" : "Resume"}</Button>
        )}
        {c.explanation ? <p className="text-sm text-[var(--nx-ink-2)]" role="status" data-testid="pause-explanation">{c.explanation}</p> : null}
      </div>
      {error ? <ErrorState error={error} title={c.action === "pause" ? "Could not pause" : "Could not resume"} /> : null}
    </div>
  );
}
