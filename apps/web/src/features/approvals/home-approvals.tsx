import { Link } from "@tanstack/react-router";
import { useApprovals } from "./api";
import { ApprovalCard } from "./approval-card";
import { sortPending } from "./approval-model";

/**
 * Home highlight (until the full dashboard of US7): anything waiting for the user is shown first and unmissably, with
 * the same decision controls as the Approvals page.
 */
export function HomeApprovals() {
  const pending = useApprovals({ status: "pending" });
  const items = sortPending(pending.data ?? []);
  if (items.length === 0) return null;
  return (
    <section aria-label="Needs your attention" className="mb-6 flex flex-col gap-3 rounded-[var(--nx-radius-md)] border-2 border-warning p-4" data-testid="home-approvals">
      <h2 className="text-lg font-semibold">{items.length === 1 ? "1 action is waiting for your approval" : `${String(items.length)} actions are waiting for your approval`}</h2>
      <ul className="flex flex-col gap-3" aria-label="Pending approvals">
        {items.slice(0, 3).map((a) => <ApprovalCard key={a.id} approval={a} highlight />)}
      </ul>
      {items.length > 3 ? <p className="text-sm"><Link to="/approvals" className="underline">See all {String(items.length)} waiting approvals</Link></p> : null}
    </section>
  );
}
