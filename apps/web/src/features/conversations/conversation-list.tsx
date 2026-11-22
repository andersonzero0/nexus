import { Button } from "@heroui/react";
import { useState } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../shared/ui/states";
import { useConversationList, useCreateConversation } from "./api";
import { Composer } from "./composer";

const when = (iso: string): string => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** An agent's conversations, newest activity first, and "New conversation" (FR-001, FR-003). */
export function ConversationList({ agentId, canStart, startBlockedReason, onOpen }: { agentId: string; canStart: boolean; startBlockedReason?: string | null; onOpen: (conversationId: string) => void }) {
  const [showArchived, setShowArchived] = useState(false);
  const list = useConversationList(agentId, showArchived);
  const create = useCreateConversation(agentId);
  const [starting, setStarting] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Conversations</h3>
        <Button size="sm" isDisabled={!canStart} onPress={() => { setStarting((s) => !s); }}>New conversation</Button>
      </div>
      {!canStart && startBlockedReason ? <p className="text-xs text-[var(--nx-ink-2)]">{startBlockedReason}</p> : null}
      {starting ? (
        <Composer
          canSend={canStart}
          blockedMessage={null}
          replying={false}
          placeholder="What do you want to talk about?"
          onSend={async (text) => {
            const res = await create.mutateAsync(text);
            setStarting(false);
            onOpen(res.conversation.id);
          }}
        />
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={showArchived} onChange={(e) => { setShowArchived(e.target.checked); }} />
        Show archived
      </label>
      {list.isPending ? <LoadingState label="Loading conversations…" /> : null}
      {list.isError ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : null}
      {list.data && list.data.items.length === 0 && !starting ? <EmptyState title={showArchived ? "No archived conversations" : "No conversations yet"} description={showArchived ? "Archived conversations show up here." : "Start one to talk with this agent in several messages."} /> : null}
      {list.data && list.data.items.length > 0 ? (
        <ul className="flex flex-col gap-1" aria-label="Conversations">
          {list.data.items.map((c) => (
            <li key={c.id}>
              <button type="button" className="nx-card flex w-full flex-col items-start gap-0.5 p-2 text-left text-sm" data-testid="conversation-item" onClick={() => { onOpen(c.id); }}>
                <span className="font-medium">{c.title}</span>
                <span className="text-xs text-[var(--nx-ink-2)]">
                  {c.agent.deleted ? "Agent deleted · " : ""}
                  {c.archived ? "Archived · " : ""}
                  {c.status === "replying" ? "Replying · " : c.status === "waiting_for_approval" ? "Waiting for your approval · " : ""}
                  {c.pendingCount > 0 ? `${String(c.pendingCount)} waiting · ` : ""}
                  {when(c.lastActivityAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
