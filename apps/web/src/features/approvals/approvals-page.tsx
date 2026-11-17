import { PageLayout, QueryState } from "../../shared/ui/states";
import { sortPending } from "./approval-model";
import { useApprovals } from "./api";
import { ApprovalCard } from "./approval-card";
import { PoliciesPanel } from "./policies-panel";

/** Approvals (FR-040..FR-043): what is waiting for the user, what was decided, and the settings that decide what asks. */
export function ApprovalsPage() {
  const pending = useApprovals({ status: "pending" });
  const all = useApprovals({});
  const decided = (all.data ?? []).filter((a) => a.status !== "pending").slice(0, 20);
  return (
    <PageLayout title="Approvals" description="Actions your agents want to take that need your OK first.">
      <section aria-label="Waiting for you" className="mb-8 flex flex-col gap-3" data-testid="pending-approvals">
        <h2 className="text-lg font-semibold">Waiting for you</h2>
        <QueryState
          query={pending}
          isEmpty={(items) => items.length === 0}
          empty={{ title: "Nothing is waiting", description: "When an agent needs your OK for something, it shows up here and the agent waits." }}
          loadingLabel="Loading approvals…"
        >
          {(items) => (
            <ul className="flex flex-col gap-3" aria-label="Pending approvals">
              {sortPending(items).map((a) => <ApprovalCard key={a.id} approval={a} highlight />)}
            </ul>
          )}
        </QueryState>
      </section>
      {decided.length > 0 ? (
        <section aria-label="Recent decisions" className="mb-8 flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Recent decisions</h2>
          <ul className="flex flex-col gap-3" aria-label="Decided approvals">
            {decided.map((a) => <ApprovalCard key={a.id} approval={a} />)}
          </ul>
        </section>
      ) : null}
      <PoliciesPanel />
    </PageLayout>
  );
}
