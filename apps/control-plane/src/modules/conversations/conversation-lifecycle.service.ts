import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { uuidv7 } from "@nexus/domain";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { isForeignKeyViolation } from "../../common/pg-errors.js";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { auditRecords, conversationHandoffs, conversationMessages, conversations, executions, userSettings } from "../../infra/db/schema/index.js";
import { AgentsService } from "../agents/agents.service.js";
import type { TxContext } from "../executions/event-writer.service.js";
import { deleteExecutionData } from "../executions/delete.service.js";
import { RetentionService } from "../executions/retention.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { publishConversationRemoved } from "../realtime/topics/conversations.topic.js";
import { ConversationEventsService } from "./conversation-events.service.js";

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
    const conv = (await this.db.select().from(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.ownerId, ownerId))).limit(1))[0];
    if (!conv) throw notFound("Conversation");
    if (conv.activeTurnId !== null) throw new NexusError("INVALID_TRANSITION", "The agent is replying; stop it before deleting the conversation");
    const generating = (await this.db.select({ id: conversationHandoffs.id }).from(conversationHandoffs).where(and(eq(conversationHandoffs.fromConversationId, conv.id), eq(conversationHandoffs.status, "generating"))).limit(1))[0];
    if (generating) throw new NexusError("INVALID_TRANSITION", "The agent is writing a handoff note; cancel it before deleting the conversation");

    const turns = await this.db.select({ id: executions.id }).from(executions).where(eq(executions.conversationId, conv.id));
    for (const t of turns) {
      const gone = await deleteExecutionData(this.db, this.blobs, t.id);
      if (!gone) throw new NexusError("INVALID_TRANSITION", "A turn of this conversation is still running; stop it before deleting the conversation");
    }
    try {
      await this.db.transaction(async (tx) => {
        const row = (await tx.select().from(conversations).where(eq(conversations.id, conv.id)).for("update").limit(1))[0];
        if (!row) return;
        await tx.insert(auditRecords).values({
          id: uuidv7(), actorKind: reason === "user" ? "user" : "platform", actorId: reason === "user" ? ownerId : null, action: "conversation.deleted", targetKind: "conversation", targetId: conv.id,
          outcome: "success", details: { agentId: conv.agentId, turns: turns.length, reason },
        });
        await tx.delete(conversations).where(eq(conversations.id, conv.id));
      });
    } catch (e) {
      // a message arrived between the check and the delete and started a new turn: nothing is half-deleted, the owner can try again
      if (isForeignKeyViolation(e)) throw new NexusError("INVALID_TRANSITION", "The conversation became active again; stop it and try again");
      throw e;
    }
    publishConversationRemoved(this.realtime, conv.id, conv.agentId);
  }

  /** FR-024: a conversation is removed whole once its last activity is older than the owner's execution retention. */
  async retainConversations(now: Date): Promise<{ conversations: number }> {
    let removed = 0;
    const policies = await this.db.select({ owner: userSettings.ownerId, days: userSettings.retentionExecutionDays }).from(userSettings);
    for (const p of policies) {
      if (p.days === null) continue;
      const cutoff = new Date(now.getTime() - p.days * 86_400_000);
      const due = await this.db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.ownerId, p.owner), lt(conversations.lastActivityAt, cutoff), isNull(conversations.activeTurnId)));
      for (const c of due) {
        try {
          await this.remove(p.owner, c.id, "retention");
          removed++;
        } catch {
          // active again, or a handoff is being written: kept; the next pass looks again
        }
      }
    }
    return { conversations: removed };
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
