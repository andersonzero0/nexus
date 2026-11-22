import type { ConversationSummary } from "@nexus/contracts";
import type { RealtimeService } from "../realtime.service.js";

/**
 * Static `conversations` topic (spec 003): no snapshot, deltas only (lists refetch on reconnect).
 * `conversation.summary_changed` carries the full summary; `conversation.removed` tells lists to drop the row.
 */
export function publishConversationSummary(realtime: RealtimeService, conversation: ConversationSummary): void {
  realtime.publish("conversations", { type: "conversation.summary_changed", conversation });
}

export function publishConversationRemoved(realtime: RealtimeService, conversationId: string, agentId: string): void {
  realtime.publish("conversations", { type: "conversation.removed", conversationId, agentId });
}
