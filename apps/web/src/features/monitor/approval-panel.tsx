import { useApprovals } from "../approvals/api";
import { ApprovalCard } from "../approvals/approval-card";
import { sortPending } from "../approvals/approval-model";

/**
 * Pending approvals of ONE execution, right above its timeline (US4, FR-040). It is driven by the `approvals` topic
 * (subscribed once in the app layout), so a new request shows up within the 2 s target while the agent waits.
 */
export function ApprovalPanel({ executionId }: { executionId: string }) {
  const pending = useApprovals({ status: "pending", executionId });
  const items = sortPending(pending.data ?? []);
  if (items.length === 0) return null;
  return (
    <section aria-label="Needs your approval" className="flex flex-col gap-2 rounded-[var(--nx-radius-md)] border border-warning p-3" data-testid="approval-panel">
      <h2 className="font-semibold">{items.length === 1 ? "The agent is waiting for your approval" : `The agent is waiting for ${String(items.length)} approvals`}</h2>
      <ul className="flex flex-col gap-3" aria-label="Pending approvals for this task">
        {items.map((a) => <ApprovalCard key={a.id} approval={a} showExecutionLink={false} highlight />)}
      </ul>
    </section>
  );
}
