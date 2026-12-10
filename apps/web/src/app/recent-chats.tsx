import { Link, useRouterState } from "@tanstack/react-router";
import type { ConversationStatus } from "@nexus/contracts";
import { useRecentConversations } from "../features/conversations/api";

const ROW = "flex items-center gap-2 px-3 py-1.5 text-sm transition-colors";
const ROW_IDLE = `${ROW} text-[var(--nx-ink-2)] hover:bg-[var(--nx-row-hover)] hover:text-[var(--nx-ink-1)]`;
const ROW_CURRENT = `${ROW} bg-[var(--nx-row-selected)] font-medium text-[var(--nx-ink-1)]`;

/** Words, not colour alone: the two states a person can act on. */
const STATUS_TEXT: Partial<Record<ConversationStatus, string>> = { replying: "Replying", waiting_for_approval: "Needs you" };

/** The newest chats under Inbox; shows nothing until there is one. */
export function RecentChats({ onNavigate }: { onNavigate?: () => void }) {
  const recent = useRecentConversations(8);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const items = recent.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h2 className="px-3 text-xs font-medium uppercase tracking-wide text-[var(--nx-ink-2)]">Recent</h2>
      <ul aria-label="Recent chats" className="flex flex-col gap-0.5">
        {items.map((c) => {
          const current = pathname === `/c/${c.id}`;
          const status = STATUS_TEXT[c.status];
          return (
            <li key={c.id}>
              <Link
                to="/c/$conversationId"
                params={{ conversationId: c.id }}
                aria-current={current ? "page" : undefined}
                title={c.title}
                className={current ? ROW_CURRENT : ROW_IDLE}
                style={{ borderRadius: "var(--nx-radius-md)" }}
                onClick={onNavigate}
              >
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                {status ? <span className="shrink-0 text-xs text-[var(--nx-ink-2)]">{status}</span> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
