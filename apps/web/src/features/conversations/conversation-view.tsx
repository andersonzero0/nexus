import { Button } from "@heroui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../shared/ui/states";
import { StatusMark } from "../../shared/ui/status-mark";
import { useConversation, useConversationEvents, usePatchConversation, useSendMessage, useStopConversation, useResumeConversation, useTurns } from "./api";
import { ApiError } from "../../shared/api/client";
import { useAgent } from "../agents/api";
import { Composer } from "./composer";
import { ContextMeter } from "./context-meter";
import { HandoffDialog } from "./handoff-dialog";
import { InlineApproval } from "./inline-approval";
import { DeleteConversationDialog, RenameDialog } from "./manage-dialogs";
import { MessageList } from "./message-list";
import { PendingChips } from "./pending-chips";
import { projectChat, type TurnView } from "./model/project";
import { workingLabel } from "./model/working";
import { ExecutionEventSchema, type ExecutionEvent } from "@nexus/contracts";
import { mergeBySeq } from "./model/project";
import { useConversationLive, useLiveTurnEvents } from "./use-conversation-live";

const RECENT_REJECTION_MS = 30_000;
const STATUS_LABEL = { idle: "Ready", replying: "Replying", waiting_for_approval: "Waiting for your approval", closed: "Closed" } as const;

/** Parses the events a turn came with; a malformed one is dropped (the contract is checked at the boundary). */
export const parseEvents = (raw: ReadonlyArray<Record<string, unknown>>): ExecutionEvent[] => raw.flatMap((e) => { const p = ExecutionEventSchema.safeParse(e); return p.success ? [p.data] : []; });

/** One conversation: header, the log (history + live), and the composer. `hideHeader` leaves the title and status to a page header; the manage actions stay. */
export function ConversationView({ conversationId, onClose, onOpenConversation, fill = false, hideHeader = false }: { conversationId: string; onClose?: () => void; onOpenConversation?: (id: string) => void; fill?: boolean; hideHeader?: boolean }) {
  const detail = useConversation(conversationId);
  const turnsQuery = useTurns(conversationId);
  const events = useConversationEvents(conversationId);
  const send = useSendMessage(conversationId);
  const stop = useStopConversation(conversationId);
  const resume = useResumeConversation(conversationId);
  const live = useLiveTurnEvents(turnsQuery.turns.map((t) => t.id));
  const patch = usePatchConversation(conversationId);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [restore, setRestore] = useState<{ id: number; text: string } | null>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const agent = useAgent(detail.data?.agent.deleted === false ? detail.data.agent.id : null);
  useConversationLive(conversationId, detail.data, turnsQuery.turns, events.isSuccess);

  // FR-028: a reply the provider refused as too long gives its message texts back to the input. Only a RECENT rejection does (the owner is
  // looking at it, or just created the conversation with it): history opened days later must not refill the box.
  const restored = useRef(new Set<number>());
  const openedAt = useRef(Date.now());
  useEffect(() => {
    if (!events.data) return;
    const recent = events.data.filter((e) => e.type === "turn.rejected" && !restored.current.has(e.seq) && Date.parse(e.at) >= openedAt.current - RECENT_REJECTION_MS);
    for (const e of events.data) if (e.type === "turn.rejected") restored.current.add(e.seq);
    if (recent.length === 0) return;
    const texts = new Map<string, string>();
    for (const e of events.data) if (e.type === "message.accepted") texts.set(e.payload.messageId, e.payload.text);
    const back = recent.flatMap((e) => (e.type === "turn.rejected" ? e.payload.messageIds.map((m) => texts.get(m) ?? "").filter((t) => t.length > 0) : []));
    if (back.length > 0) setRestore({ id: Date.now(), text: back.join("\n\n") });
  }, [events.data]);

  const views: TurnView[] = turnsQuery.turns.map((t) => ({
    id: t.id,
    number: t.number,
    kind: t.kind,
    state: t.state,
    excluded: t.excludedFromContext,
    events: mergeBySeq(parseEvents(t.events), live[t.id] ?? []),
  }));
  const entries = useMemo(() => projectChat({ turns: views, events: events.data ?? [] }), [views, events.data]);

  if (detail.isPending || turnsQuery.isPending || events.isPending) return <LoadingState label="Opening the conversation…" skeleton />;
  if (detail.isError) return <ErrorState error={detail.error} title="Could not open the conversation" onRetry={() => void detail.refetch()} />;
  if (turnsQuery.isError) return <ErrorState error={turnsQuery.error} title="Could not load the messages" onRetry={() => void turnsQuery.refetch()} />;
  const d = detail.data;
  const replying = d.activeTurn?.kind === "reply";

  return (
    <section aria-label={`Conversation: ${d.title}`} className={fill ? "flex min-h-0 flex-1 flex-col gap-2" : "flex flex-col gap-3"} data-testid="conversation-view" data-status={d.status}>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        {hideHeader ? null : (
          <>
        <h3 className="text-base font-medium">{d.title}</h3>
        <div className="flex items-center gap-2 text-sm">
          <span data-testid="conversation-status">{STATUS_LABEL[d.status]}</span>
          {d.status === "replying" || d.status === "waiting_for_approval" ? <StatusMark domain="execution" value={d.status === "replying" ? "running" : "waiting_for_approval"} /> : null}
          {onClose ? <button type="button" className="nx-field px-2 py-1" onClick={onClose}>Back to conversations</button> : null}
        </div>
          </>
        )}
        {fill ? (
          <details className="w-full">
            <summary className="cursor-pointer text-sm text-[var(--nx-ink-2)]">Options and usage</summary>
            <div className="flex flex-col gap-2 pt-2">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Manage this conversation">
          <Button size="sm" variant="secondary" onPress={() => { setRenaming(true); }}>Rename</Button>
          <Button size="sm" variant="secondary" isDisabled={patch.isPending} onPress={() => { patch.mutate({ archived: !d.archived }); }}>{d.archived ? "Unarchive" : "Archive"}</Button>
          <Button size="sm" variant="danger-soft" isDisabled={d.activeTurn !== null} onPress={() => { setDeleting(true); }}>Delete…</Button>
        </div>
        <div className="w-full"><ContextMeter meter={d.meter} currentModelId={agent.data?.modelId} onHandoff={d.agent.deleted ? undefined : () => { setHandoffOpen(true); }} /></div>
            </div>
          </details>
        ) : (
          <>
        <div className="flex w-full flex-wrap gap-2" role="group" aria-label="Manage this conversation">
          <Button size="sm" variant="secondary" onPress={() => { setRenaming(true); }}>Rename</Button>
          <Button size="sm" variant="secondary" isDisabled={patch.isPending} onPress={() => { patch.mutate({ archived: !d.archived }); }}>{d.archived ? "Unarchive" : "Archive"}</Button>
          <Button size="sm" variant="danger-soft" isDisabled={d.activeTurn !== null} onPress={() => { setDeleting(true); }}>Delete…</Button>
        </div>
        <div className="w-full"><ContextMeter meter={d.meter} currentModelId={agent.data?.modelId} onHandoff={d.agent.deleted ? undefined : () => { setHandoffOpen(true); }} /></div>
          </>
        )}
        {patch.isError ? <ErrorState error={patch.error} title="Could not change the conversation" /> : null}
      </header>
      <RenameDialog key={d.title} conversationId={conversationId} title={d.title} open={renaming} onClose={() => { setRenaming(false); }} />
      <HandoffDialog conversationId={conversationId} handoff={d.handoff} open={handoffOpen} onClose={() => { setHandoffOpen(false); }} onOpenConversation={onOpenConversation} />
      <DeleteConversationDialog conversationId={conversationId} title={d.title} open={deleting} onClose={() => { setDeleting(false); }} onDeleted={() => { setDeleting(false); onClose?.(); }} />
      {entries.length === 0 ? <EmptyState title="No messages yet" description="Say something to start." /> : null}
      <MessageList
        fill={fill}
        working={workingLabel(d.status, entries)}
        entries={entries}
        {...(!d.agent.deleted && agent.data?.memoryMode === "persistent" ? { teach: { agentId: d.agent.id, conversationId } } : {})}
        hasOlder={turnsQuery.hasNextPage}
        loadingOlder={turnsQuery.isFetchingNextPage}
        renderApproval={(e) => <InlineApproval approvalRequestId={e.approvalRequestId} status={e.status} />}
        onLoadOlder={() => void turnsQuery.fetchNextPage()}
        noteActions={{
          busy: resume.isPending || stop.isPending,
          onResume: () => { resume.mutate(); },
          onHandoff: () => { setHandoffOpen(true); },
          onDiscard: () => { stop.mutate(undefined, { onSuccess: (r) => { if (r.discarded.length > 0) setRestore({ id: Date.now(), text: r.discarded.map((m) => m.text).join("\n\n") }); } }); },
        }}
      />
      <PendingChips pending={d.pending} />
      {resume.isError ? <ErrorState error={resume.error} title="Could not continue" /> : null}
      <div className={fill ? "shrink-0" : undefined}>
      <Composer
        compact={fill}
        canSend={d.canSend}
        blockedMessage={d.sendBlockedReason?.message ?? null}
        replying={replying}
        onSend={(text) => send.mutateAsync(text)}
        onStop={() => { stop.mutate(undefined, { onSuccess: (r) => { if (r.discarded.length > 0) setRestore({ id: Date.now(), text: r.discarded.map((m) => m.text).join("\n\n") }); } }); }}
        stopping={stop.isPending}
        restore={restore}
        refusalAction={(error: ApiError) => (error.code === "CONTEXT_WINDOW_EXCEEDED" ? <Button size="sm" className="mt-1" onPress={() => { setHandoffOpen(true); }}>Continue in a new conversation</Button> : null)}
      />
      </div>
    </section>
  );
}
