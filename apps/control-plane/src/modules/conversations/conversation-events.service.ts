import { Inject, Injectable } from "@nestjs/common";
import { ConversationEventSchema, type ConversationEventType, type ConversationSummary } from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { eq, sql } from "drizzle-orm";
import { conversationEvents, conversations } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import type { TxContext } from "../executions/event-writer.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { publishConversationEvent, type WireConversationEvent } from "../realtime/topics/conversation.topic.js";
import { publishConversationSummary } from "../realtime/topics/conversations.topic.js";

export type ConversationActor = "user" | "platform" | "agent";

/**
 * The only writer of `conversation_events` (spec 003, T031). `seq` is allocated by incrementing `conversations.last_seq`; that
 * UPDATE holds the conversation row lock until commit, so concurrent writers serialize and `seq` is gap-free per conversation.
 * The event commits in the same transaction as the change it describes and is published only after the commit.
 *
 * LOCK ORDER (research R6): callers lock any execution row they need BEFORE calling `append`, because `append` locks the
 * conversation row and nothing may wait for an execution lock while holding a conversation lock.
 */
@Injectable()
export class ConversationEventsService {
  /** Set by `ConversationsQueryService` (which needs this service, so it cannot be injected here). */
  private summaryBuilder: ((conversationId: string) => Promise<ConversationSummary | null>) | undefined;
  private readonly scheduledSummaries = new WeakMap<TxContext, Set<string>>();

  constructor(
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  setSummaryBuilder(build: (conversationId: string) => Promise<ConversationSummary | null>): void {
    this.summaryBuilder = build;
  }

  /** Allocates the next `seq`, redacts, validates against the contract, inserts, and queues the publication after commit. */
  async append(
    ctx: TxContext,
    conversationId: string,
    type: ConversationEventType,
    actor: ConversationActor,
    payload: unknown,
    turnId?: string,
  ): Promise<WireConversationEvent> {
    const bumped = await ctx.tx.update(conversations).set({ lastSeq: sql`${conversations.lastSeq} + 1` }).where(eq(conversations.id, conversationId)).returning({ seq: conversations.lastSeq });
    const seq = bumped[0]?.seq;
    if (seq === undefined) throw new Error(`Cannot append event: conversation ${conversationId} not found`);
    const id = uuidv7();
    const at = new Date();
    const redacted = this.redaction.redactJson(payload);
    const wire = { id, conversationId, seq, type, at: at.toISOString(), actor, payload: redacted, ...(turnId ? { turnId } : {}) };
    // Contract check: a malformed event is a bug, never persisted.
    ConversationEventSchema.parse(wire);
    await ctx.tx.insert(conversationEvents).values({ id, conversationId, seq, type, at, actor, turnId: turnId ?? null, payload: redacted });
    ctx.afterCommit(() => {
      publishConversationEvent(this.realtime, wire);
    });
    return wire;
  }

  /** Publishes `conversation.summary_changed` on the static topic after the transaction commits (once per transaction). */
  publishSummary(ctx: TxContext, conversationId: string): void {
    let scheduled = this.scheduledSummaries.get(ctx);
    if (!scheduled) {
      scheduled = new Set();
      this.scheduledSummaries.set(ctx, scheduled);
    }
    if (scheduled.has(conversationId)) return;
    scheduled.add(conversationId);
    ctx.afterCommit(() => {
      void this.summaryBuilder?.(conversationId)
        .then((summary) => {
          if (summary) publishConversationSummary(this.realtime, summary);
        })
        .catch(() => undefined);
    });
  }
}
