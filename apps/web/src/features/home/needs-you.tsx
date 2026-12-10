import type { ApprovalRequest } from "@nexus/contracts";
import { BoxedList, BoxedRow } from "../../shared/ui/boxed-list";
import { ApprovalIcon } from "../../shared/ui/icons";

/** What waits for the owner's decision; each row opens the chat it came from, or the Inbox when there is none. */
export function NeedsYou({ approvals }: { approvals: ReadonlyArray<ApprovalRequest> }) {
  if (approvals.length === 0) return <p className="px-1 text-sm text-[var(--nx-ink-2)]">Nothing is waiting for you</p>;
  return (
    <BoxedList label="Needs you">
      {approvals.map((a) => (
        <BoxedRow key={a.id} to={a.conversation ? `/c/${a.conversation.id}` : "/approvals"} icon={<ApprovalIcon />} title={`${a.agent.name} wants to use ${a.operation}`} subtitle={a.resource?.name ?? "No machine"} end={<span className="text-sm text-[var(--nx-ink-2)]">Decide</span>} />
      ))}
    </BoxedList>
  );
}
