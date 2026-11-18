import { useApprovals } from "../../approvals/api";
import { ApprovalCard } from "../../approvals/approval-card";
import { sortPending } from "../../approvals/approval-model";
import { PanelShell } from "./connect-panel";

export interface ApprovalTarget {
  readonly kind: "agent" | "resource";
  readonly id: string;
}

/**
 * The approval card(s) of one pin, on the canvas: the SAME card as /approvals (same masked parameters, optional note, approve / reject).
 * Deciding is disabled while the workspace is out of date; a request that is no longer pending in the latest data is not shown.
 */
export function ApprovalPopover({ target, stale, onClose }: { target: ApprovalTarget; stale: boolean; onClose: () => void }) {
  const pending = useApprovals({ status: "pending" });
  const items = sortPending((pending.data ?? []).filter((a) => (target.kind === "agent" ? a.agent.id === target.id : a.resource?.id === target.id)));
  const first = items[0];
  const title = first ? (items.length === 1 ? `Approval needed: ${first.operation} by ${first.agent.name}` : `${String(items.length)} approvals needed`) : "Approval needed";
  return (
    <PanelShell title={title} testId="approval-popover" onClose={onClose}>
      {items.length === 0 ? <p className="text-sm" role="status">Nothing is waiting for you here any more.</p> : null}
      {stale ? <p className="text-sm text-[var(--nx-status-attention-ink)]" role="status">Out of date — reconnecting. Deciding is paused until the workspace is up to date.</p> : null}
      <ul className="flex flex-col gap-3" aria-label="Pending approvals here">
        {items.map((a) => (
          <ApprovalCard key={a.id} approval={a} highlight disabled={stale} />
        ))}
      </ul>
    </PanelShell>
  );
}
