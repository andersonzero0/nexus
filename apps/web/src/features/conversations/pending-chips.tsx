import type { PendingMessage } from "@nexus/contracts";

/**
 * Messages the owner sent while the agent worked. They are not in the chat yet: the agent takes them at its next step (or they
 * start the next reply), so they wait here, in the order they were sent (FR-012).
 */
export function PendingChips({ pending }: { pending: readonly PendingMessage[] }) {
  if (pending.length === 0) return null;
  return (
    <ul aria-label="Messages waiting for the agent" className="flex flex-col gap-1" data-testid="pending-chips">
      {pending.map((m) => (
        <li key={m.id} className="ml-8 self-end rounded-[var(--nx-radius-md)] border border-dashed border-[var(--nx-line)] px-2 py-1 text-sm" data-testid="pending-chip">
          <p className="whitespace-pre-wrap break-words text-[var(--nx-ink-2)]">{m.text}</p>
          <p className="text-xs text-[var(--nx-ink-2)]">Waiting for the agent</p>
        </li>
      ))}
    </ul>
  );
}
