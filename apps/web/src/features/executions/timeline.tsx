import type { Activity, ExecutionEvent } from "@nexus/contracts";
import { useEffect, useRef } from "react";
import { isHighlighted, isSelectableEvent, type Selection } from "../monitor/correlation";
import { describeApprovalDecided, describeApprovalRequested } from "../monitor/timeline-entries/approvals";
import { describeGrantRevoked, describeToolDenied, type AccessEntryKind } from "../monitor/timeline-entries/access";
import { Chip } from "../../shared/ui/dialog";

export const ACTIVITY_LABEL: Record<Activity, string> = {
  idle: "Idle",
  thinking: "Thinking",
  requesting_tool: "Requesting tool",
  executing: "Executing",
  waiting_for_approval: "Waiting for approval",
  waiting_for_resource: "Waiting for a resource",
  held_by_user: "Held by user",
  finished: "Finished",
};

/** One-line human summary per event type. Tool request and tool outcome are separate entries (never merged). */
export function describeEvent(e: ExecutionEvent): { title: string; detail?: string; tone: "neutral" | "success" | "danger" | "warning"; kind?: AccessEntryKind } | null {
  switch (e.type) {
    case "execution.state_changed": return { title: `State: ${e.payload.to.replaceAll("_", " ")}`, ...(e.payload.reason ? { detail: e.payload.reason } : {}), tone: e.payload.to === "failed" ? "danger" : e.payload.to === "completed" ? "success" : "neutral" };
    case "execution.queued_waiting": return { title: `Waiting for ${e.payload.resourceName}`, tone: "warning" };
    case "step.started": return { title: `Step ${String(e.payload.index + 1)} started`, tone: "neutral" };
    case "model.call_started": return { title: `Model call · ${e.payload.modelId}`, tone: "neutral" };
    case "model.retry_scheduled": return { title: `Retry ${String(e.payload.attempt)} in ${String(e.payload.delayMs)} ms`, detail: e.payload.error.message, tone: "warning" };
    case "model.call_completed": return { title: `Model replied (${e.payload.stopReason})`, detail: `${String(e.payload.usage.inputTokens)} in / ${String(e.payload.usage.outputTokens)} out tokens`, tone: "neutral" };
    case "model.refused": return { title: "Model refused", tone: "warning" };
    case "agent.message": return { title: "Agent", detail: e.payload.text, tone: "neutral" };
    case "tool.requested": return { title: `Requested tool ${e.payload.toolKey}`, detail: JSON.stringify(e.payload.paramsMasked), tone: "neutral" };
    case "tool.denied": return describeToolDenied(e);
    case "grant.revoked": return describeGrantRevoked(e);
    case "approval.requested": return describeApprovalRequested(e);
    case "approval.decided": return describeApprovalDecided(e);
    case "tool.executing": return { title: "Tool executing", tone: "neutral" };
    case "tool.succeeded": return { title: "Tool succeeded", detail: e.payload.resultSummary, tone: "success" };
    case "tool.failed": return { title: "Tool failed", detail: e.payload.error.message, tone: "danger" };
    case "tool.held": return { title: "Tool call on hold", detail: e.payload.reason === "user_control" ? "You are controlling the desktop; the call resumes when you hand control back." : "The resource is unavailable; the call resumes when it returns.", tone: "warning" };
    case "resource.unavailable": return { title: "Resource became unavailable", detail: `${e.payload.reason}. This task keeps going: its next action on the resource waits until it is back, or is refused if it is gone.`, tone: "danger" };
    case "resource.control_taken": return { title: "You took control", detail: "Agent actions on this desktop are on hold.", tone: "warning" };
    case "resource.control_returned": return { title: "Control handed back to the agent", tone: "success" };
    case "tool.outcome_unknown": return { title: "Tool outcome unknown", detail: e.payload.safeToRetry ? "The platform stopped while this ran. It is safe to repeat, but it was not run again automatically." : "The platform stopped while this ran. It was NOT run again: repeating it could repeat a side effect, so check the result first.", tone: "warning" };
    case "limit.reached": return { title: `Limit reached: ${e.payload.limit.replace("_", " ")}`, tone: "warning" };
    case "execution.result": return { title: "Result", detail: e.payload.result, tone: "success" };
    case "execution.error": return { title: `Error ${e.payload.code}`, detail: e.payload.message, tone: "danger" };
    case "warning": return { title: `Warning ${e.payload.code}`, detail: e.payload.message, tone: "warning" };
    case "platform.reminder": return { title: e.payload.kind === "denial" ? "Platform note: do not try that again" : "Platform note: try another way", detail: `${e.payload.code}. ${e.payload.text}`, tone: "warning" };
    case "capture.failed": return { title: "Capture failed", detail: `An image of this step could not be stored: ${e.payload.error}`, tone: "warning" };
    default: return null;
  }
}

const TONE_CLS = { neutral: "border-[var(--nx-line)]", success: "border-[var(--nx-status-success)]", danger: "border-[var(--nx-status-danger)]", warning: "border-[var(--nx-status-attention)]" } as const;

export interface TimelineSelection {
  readonly selection: Selection;
  readonly onSelect: (event: ExecutionEvent) => void;
}

export function Timeline({ events, selectable }: { events: readonly ExecutionEvent[]; selectable?: TimelineSelection | undefined }) {
  const ref = useRef<HTMLOListElement>(null);
  const selectedSeq = selectable?.selection.seq ?? null;
  // A pick made on the capture side scrolls its entry into view.
  useEffect(() => {
    if (selectedSeq === null) return;
    const el = ref.current?.querySelector(`[data-seq="${String(selectedSeq)}"]`);
    if (el && "scrollIntoView" in el) el.scrollIntoView({ block: "nearest" });
  }, [selectedSeq]);
  return (
    <ol ref={ref} aria-label="Execution timeline" className="flex flex-col gap-2" data-testid="timeline">
      {events.map((e) => {
        const d = describeEvent(e);
        if (!d) return null;
        const highlighted = selectable ? isHighlighted(e, selectable.selection) : false;
        const body = (
          <>
            <div className="flex flex-wrap items-baseline gap-2">
              {d.kind ? <Chip tone={d.kind === "denied" ? "danger" : "warning"}>{d.kind === "denied" ? "Denied" : "Revoked"}</Chip> : null}
              <span className="font-medium">{d.title}</span>
              <time className="text-xs text-[var(--nx-ink-2)]" dateTime={e.at}>{new Date(e.at).toLocaleTimeString()}</time>
            </div>
            {d.detail ? <p className="whitespace-pre-wrap break-words text-sm text-[var(--nx-ink-2)]">{d.detail}</p> : null}
          </>
        );
        return (
          <li key={e.seq} data-seq={e.seq} data-type={e.type} data-kind={d.kind} data-highlighted={highlighted ? "true" : undefined} className={`border-l-4 pl-3 ${TONE_CLS[d.tone]} ${highlighted ? "bg-[var(--nx-surface-3)]" : ""}`}>
            {selectable && isSelectableEvent(e) ? (
              <button type="button" aria-pressed={highlighted} onClick={() => { selectable.onSelect(e); }} className="block w-full cursor-pointer text-left">
                {body}
              </button>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ol>
  );
}
