import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { MoreIcon } from "../../../shared/ui/icons";
import { useCancelExecution, usePauseExecution, useResumeExecution } from "../../executions/api";
import { ACTIVITY_LABEL } from "../../executions/timeline";
import { pauseControl } from "../../monitor/controls";
import { useWorkspaceActions } from "../actions";
import { truncateTask, type AgentActivity } from "../model/activity";

/** What the agent is doing now: the activity, the task (a link to the live monitor) and a menu to cancel / pause / resume it. */
export function ActivityLine({ activity }: { activity: AgentActivity }) {
  const { stale } = useWorkspaceActions();
  const cancel = useCancelExecution(activity.executionId);
  const pause = usePauseExecution(activity.executionId);
  const resume = useResumeExecution(activity.executionId);
  const qc = useQueryClient();
  // a pause request changes no state or activity, so the canvas detail is refreshed by hand to show "Keep running" at once
  const refresh = { onSettled: (): void => { void qc.invalidateQueries({ queryKey: ["executions", "canvas-detail", activity.executionId] }); } };
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true); // capture: the canvas pane stops pointer events from bubbling
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [open]);
  const d = activity.detail;
  const control = d ? pauseControl({ state: activity.state, pauseSupported: d.pauseSupported, pauseUnsupportedReason: d.pauseUnsupportedReason, pauseRequestedAt: d.pauseRequestedAt }) : null;
  const error = cancel.error ?? pause.error ?? resume.error;
  return (
    <div ref={root} className="nx-activity nodrag nopan" data-testid="agent-activity" data-state={activity.state}>
      <Link to="/executions/$executionId" params={{ executionId: activity.executionId }} className="nx-activity-link" title={activity.task}>
        <span className="nx-activity-label">{ACTIVITY_LABEL[activity.activity]}</span>
        <span className="nx-activity-task">{truncateTask(activity.task)}</span>
      </Link>
      <button type="button" className="nx-icon-button" aria-label="Task actions" aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen((o) => !o); }}>
        <MoreIcon />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="Task actions"
          className="nx-menu nx-activity-menu"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
            }
          }}
        >
          {control && control.action === "pause" ? (
            <button type="button" role="menuitem" className="nx-menu-item" aria-disabled={stale || control.disabled || pause.isPending} title={control.explanation ?? undefined} onClick={() => { if (!stale && !control.disabled) { pause.mutate(undefined, refresh); setOpen(false); } }}>
              Pause
            </button>
          ) : null}
          {control && control.action === "resume" ? (
            <button type="button" role="menuitem" className="nx-menu-item" aria-disabled={stale || resume.isPending} onClick={() => { if (!stale) { resume.mutate(undefined, refresh); setOpen(false); } }}>
              {control.pausing ? "Keep running" : "Resume"}
            </button>
          ) : null}
          <button type="button" role="menuitem" className="nx-menu-item" aria-disabled={stale || cancel.isPending} onClick={() => { if (!stale) { cancel.mutate(); setOpen(false); } }}>
            Cancel task
          </button>
        </div>
      ) : null}
      {error ? <p role="alert" className="nx-block-reason">{error instanceof Error ? error.message : "The action failed."}</p> : null}
    </div>
  );
}
