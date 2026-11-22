import { ConversationEventSchema, ExecutionEventSchema, type ConversationDetail, type ConversationEvent, type ConversationTurn, type ExecutionEvent } from "@nexus/contracts";
import { useQueries, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useWs } from "../../app/providers";
import { conversationKeys } from "./api";
import { mergeBySeq } from "./model/project";

/** Folds one conversation event into the cache of events (de-duplicated by `seq`). */
export function applyConversationEvent(qc: QueryClient, conversationId: string, raw: unknown): ConversationEvent | undefined {
  const parsed = ConversationEventSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  qc.setQueryData<ConversationEvent[]>(conversationKeys.events(conversationId), (old) => mergeBySeq(old ?? [], [parsed.data]));
  return parsed.data;
}

/** Folds one execution event of a turn into the live cache of that turn. */
export function applyTurnEvent(qc: QueryClient, turnId: string, raw: unknown): void {
  const parsed = ExecutionEventSchema.safeParse(raw);
  if (!parsed.success) return;
  qc.setQueryData<ExecutionEvent[]>(conversationKeys.live(turnId), (old) => mergeBySeq(old ?? [], [parsed.data]));
}

/**
 * Keeps a conversation live (spec 003, contracts/websocket-protocol.md "Client rules"): subscribes `conversation:<id>` from the
 * `seq` of the events already loaded, and `execution:<activeTurn>` from the turn's `lastSeq`. After a reconnect `NexusWs` resubscribes
 * both from the last `seq` it saw, so nothing is lost (FR-032). Conversation events invalidate what they changed; turn events
 * are merged by `seq` into a live cache that the projection merges with the REST copy.
 */
export function useConversationLive(conversationId: string, detail: ConversationDetail | undefined, turns: readonly ConversationTurn[], eventsLoaded: boolean): void {
  const ws = useWs();
  const qc = useQueryClient();
  const activeTurnId = detail?.activeTurn?.id ?? null;
  const activeTurn = turns.find((t) => t.id === activeTurnId);
  const turnsLoaded = turns.length > 0 || detail?.activeTurn === null;
  const turnAfter = activeTurn?.lastSeq;

  // conversation:<id>
  useEffect(() => {
    if (!eventsLoaded) return;
    const afterSeq = qc.getQueryData<ConversationEvent[]>(conversationKeys.events(conversationId))?.at(-1)?.seq ?? 0;
    return ws.subscribe(
      `conversation:${conversationId}`,
      (event) => {
        const ev = applyConversationEvent(qc, conversationId, event);
        if (!ev) return;
        void qc.invalidateQueries({ queryKey: conversationKeys.detail(conversationId) });
        if (ev.type === "turn.started" || ev.type === "turn.ended" || ev.type === "turn.rejected") void qc.invalidateQueries({ queryKey: conversationKeys.turns(conversationId) });
        if (ev.type === "conversation.updated" || ev.type === "conversation.created") void qc.invalidateQueries({ queryKey: conversationKeys.all });
      },
      undefined,
      { afterSeq },
    );
  }, [ws, qc, conversationId, eventsLoaded]);

  // execution:<activeTurn>
  useEffect(() => {
    if (!activeTurnId || !turnsLoaded) return;
    const cached = qc.getQueryData<ExecutionEvent[]>(conversationKeys.live(activeTurnId))?.at(-1)?.seq ?? 0;
    // the turn may have changed state between the detail fetch and this subscription (an approval asked within milliseconds, say):
    // the replay starts after what the turns page already holds, so refetch the detail once instead of trusting it
    void qc.invalidateQueries({ queryKey: conversationKeys.detail(conversationId) });
    return ws.subscribe(
      `execution:${activeTurnId}`,
      (event) => {
        applyTurnEvent(qc, activeTurnId, event);
        // the turn waiting for an approval (or going on) changes what the conversation shows: its status and whether it can send
        if (event["type"] === "execution.state_changed") void qc.invalidateQueries({ queryKey: conversationKeys.detail(conversationId) });
      },
      undefined,
      { afterSeq: Math.max(cached, turnAfter ?? 0) },
    );
    // the subscription is per turn: it must not restart every time the turn's REST copy refreshes (`turnAfter` only seeds it)
  }, [ws, qc, conversationId, activeTurnId, turnsLoaded]);
}

/**
 * The live events of the given turns, reactive to the cache the subscription above writes to. The queries never fetch
 * (`enabled: false`): the data only ever arrives through `applyTurnEvent`.
 */
export function useLiveTurnEvents(turnIds: readonly string[]): Record<string, readonly ExecutionEvent[]> {
  const results = useQueries({
    queries: turnIds.map((id) => ({ queryKey: conversationKeys.live(id), queryFn: (): Promise<ExecutionEvent[]> => Promise.resolve([]), enabled: false, staleTime: Infinity, gcTime: 10 * 60_000 })),
  });
  return Object.fromEntries(turnIds.map((id, i) => [id, results[i]?.data ?? []]));
}
