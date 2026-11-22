import type { RealtimeService } from "../realtime.service.js";

export type WireConversationEvent = Record<string, unknown> & { seq: number; type: string; conversationId: string };

/**
 * `conversation:<id>` topic (spec 003): live delivery only. History is replayed from `conversation_events` by
 * `BackfillService.backfillConversation`, so the socket is never the only source (Principle VI). The conversation event writer
 * calls this after the transaction commits.
 */
export function publishConversationEvent(realtime: RealtimeService, ev: WireConversationEvent): void {
  realtime.publish(`conversation:${ev.conversationId}`, ev, ev.seq);
}
