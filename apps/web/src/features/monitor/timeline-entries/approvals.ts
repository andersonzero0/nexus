import type { ExecutionEvent } from "@nexus/contracts";

export interface ApprovalEntry {
  readonly title: string;
  readonly detail: string;
  readonly tone: "warning" | "success" | "danger" | "neutral";
}

/** `approval.requested`: the agent is waiting; the timeline says for what (parameters are already masked). */
export function describeApprovalRequested(e: Extract<ExecutionEvent, { type: "approval.requested" }>): ApprovalEntry {
  return { title: `Waiting for your approval: ${e.payload.operation}`, detail: e.payload.expiresAt ? `Unanswered, it counts as rejected at ${new Date(e.payload.expiresAt).toLocaleTimeString()}.` : "It waits until you decide.", tone: "warning" };
}

const DECIDED: Record<"approved" | "rejected" | "expired" | "cancelled", { title: string; tone: ApprovalEntry["tone"]; detail: string }> = {
  approved: { title: "You approved the action", tone: "success", detail: "It ran with exactly the parameters you saw." },
  rejected: { title: "You rejected the action", tone: "danger", detail: "It did not run; the agent was told." },
  expired: { title: "The approval request expired", tone: "danger", detail: "An unanswered request counts as a rejection; the action did not run." },
  cancelled: { title: "The approval request was cancelled", tone: "neutral", detail: "The task ended before it was decided; the action did not run." },
};

export function describeApprovalDecided(e: Extract<ExecutionEvent, { type: "approval.decided" }>): ApprovalEntry {
  const d = DECIDED[e.payload.decision];
  return { title: d.title, detail: e.payload.note ? `${d.detail} Note: ${e.payload.note}` : d.detail, tone: d.tone };
}
