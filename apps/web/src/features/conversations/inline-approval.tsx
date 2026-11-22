import { ApprovalCard } from "../approvals/approval-card";
import { useApproval } from "../approvals/api";
import type { ApprovalEntryStatus } from "./model/project";

/**
 * The approval a reply is waiting for, shown where it was asked (FR-017). It is the same card, and the same decision endpoint, as the
 * tray: deciding anywhere resolves it everywhere, and nothing typed in the chat decides it (FR-018).
 */
export function InlineApproval({ approvalRequestId, status }: { approvalRequestId: string; status: ApprovalEntryStatus }) {
  const approval = useApproval(approvalRequestId);
  if (approval.isPending) return <li role="status" className="text-sm text-[var(--nx-ink-2)]">Loading the approval…</li>;
  if (approval.isError) return <li role="alert" className="text-sm text-[var(--nx-status-danger-ink)]">The approval could not be loaded.</li>;
  // the chat's own events know a decision before the refetch lands: never show a stale "pending" card with live buttons
  const settled = status !== "pending" && approval.data.status === "pending";
  return <ApprovalCard approval={settled ? { ...approval.data, status } : approval.data} showExecutionLink={false} disabled={settled} />;
}
