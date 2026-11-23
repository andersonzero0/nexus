import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { and, eq, inArray } from "drizzle-orm";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { conversationMessages, conversations } from "../../infra/db/schema/index.js";
import { AgentsService } from "../agents/agents.service.js";
import type { TxContext } from "../executions/event-writer.service.js";
import { RetentionService } from "../executions/retention.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { publishConversationRemoved } from "../realtime/topics/conversations.topic.js";
import { ConversationEventsService } from "./conversation-events.service.js";
import { removeConversation, retainConversationsOnce } from "./conversation-removal.js";

/**
 * What happens to conversations when something around them ends (spec 003): deletion (FR-023), retention (FR-024) and the deletion of
 * their agent (FR-021). The executions and agents modules never import this module; it registers with their registries on init.
 */
@Injectable()
export class ConversationLifecycleService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(BLOB_STORE) private readonly blobs: BlobStore,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(ConversationEventsService) private readonly events: ConversationEventsService,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(RetentionService) private readonly retention: RetentionService,
  ) {}

  onModuleInit(): void {
    this.agents.onAgentDeleted((ctx, agentId, options) => this.onAgentDeleted(ctx, agentId, options));
    this.retention.registerPass((now) => this.retainConversations(now));
  }

  /**
   * `DELETE /conversations/:id` (FR-023, R12): refused while a turn is active or a handoff generates. Every turn goes through the blob-safe
   * `deleteExecutionData` (events, steps, tool calls, approvals, captures, blobs — locking each turn's execution row first, R6), then the
   * conversation row (messages, events and handoffs cascade; the other side of a handoff link is set to null by the FK), with one
   * `conversation.deleted` audit record. Earlier audit records stay: they carry ids without foreign keys.
   */
  async remove(ownerId: string, conversationId: string, reason: "user" | "retention" = "user"): Promise<void> {
    const removed = await removeConversation(this.db, this.blobs, ownerId, conversationId, reason);
    publishConversationRemoved(this.realtime, removed.id, removed.agentId);
  }

  /** FR-024: a conversation is removed whole once its last activity is older than the owner's execution retention. */
  async retainConversations(now: Date): Promise<{ conversations: number }> {
    return retainConversationsOnce(this.db, this.blobs, now, async (ownerId, id) => this.remove(ownerId, id, "retention"));
  }

  /**
   * FR-021: an agent was deleted. Its conversations stay readable but closed: messages still waiting are discarded and stay visible as
   * "not delivered". With `deleteHistory` the conversations go with it (their turns were deleted by the caller just before).
   */
  private async onAgentDeleted(ctx: TxContext, agentId: string, options: { readonly deleteHistory: boolean }): Promise<void> {
    const convs = await ctx.tx.select().from(conversations).where(eq(conversations.agentId, agentId)).for("update");
    if (options.deleteHistory) {
      if (convs.length === 0) return;
      await ctx.tx.delete(conversations).where(inArray(conversations.id, convs.map((c) => c.id)));
      ctx.afterCommit(() => { for (const c of convs) publishConversationRemoved(this.realtime, c.id, agentId); });
      return;
    }
    for (const conv of convs) {
      const pending = await ctx.tx.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, conv.id), eq(conversationMessages.status, "pending")));
      if (pending.length > 0) {
        await ctx.tx.update(conversationMessages).set({ status: "discarded", discardedAt: new Date() }).where(inArray(conversationMessages.id, pending.map((m) => m.id)));
        await this.events.append(ctx, conv.id, "messages.discarded", "platform", { messageIds: pending.map((m) => m.id), reason: "agent_deleted" });
      }
      await this.events.append(ctx, conv.id, "conversation.closed", "platform", { reason: "agent_deleted" });
      this.events.publishSummary(ctx, conv.id);
    }
  }
}
