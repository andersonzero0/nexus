import { Inject, Injectable } from "@nestjs/common";
import type { ConversationPatch, ConversationSummary, CreateConversationBody, CreateConversationResponse, ResumeConversationResponse, SendMessageBody, SendMessageResponse } from "@nexus/contracts";
import { MAX_PENDING_MESSAGES, autoTitle, uuidv7 } from "@nexus/domain";
import { and, asc, desc, eq } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { conversationHandoffs, conversationMessages, conversations, executions } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { EventWriterService, type TxContext } from "../executions/event-writer.service.js";
import { SubmissionCore, type ValidatedSubmission } from "../executions/submission-core.js";
import { PromptAssemblyService } from "../prompt/prompt-assembly.service.js";
import { ConversationEventsService } from "./conversation-events.service.js";
import { ConversationsQueryService } from "./conversations-query.service.js";
import { HANDOFF_GENERATING_MESSAGE, assertFits, windowOfModel, type ConversationRow, type MessageRow } from "./shared.js";
import { TurnsService } from "./turns.service.js";

/**
 * Write side of conversations (spec 003): create, send, resume. A send is validated with the SAME checks as a task submission
 * (and `AGENT_DELETED`) before anything is stored (FR-010); the conversation row is locked for the whole decision so at most one
 * turn is ever active, every message is accepted in order and delivered exactly once (FR-011).
 */
@Injectable()
export class ConversationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly evWriter: EventWriterService,
    @Inject(SubmissionCore) private readonly core: SubmissionCore,
    @Inject(TurnsService) private readonly turns: TurnsService,
    @Inject(ConversationEventsService) private readonly events: ConversationEventsService,
    @Inject(ConversationsQueryService) private readonly queries: ConversationsQueryService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(PromptAssemblyService) private readonly promptAssembly: PromptAssemblyService,
  ) {}

  /**
   * Spec 004 (FR-006, R20): the agent's prompt frame (platform layers, instructions and tools) is part of what a send must fit.
   * Refuses with `PROMPT_TOO_LARGE` when the frame alone does not fit the window; otherwise returns its size so the first send of a
   * conversation (no measured usage yet) is counted with it.
   */
  private async promptFrameTokens(validated: ValidatedSubmission, text: string): Promise<number> {
    const preview = await this.promptAssembly.assembleForPreview(this.db, {
      agentId: validated.agent.id, ownerId: validated.ownerId, memoryMode: validated.agent.memoryMode as "none" | "persistent", resourceScope: validated.resourceScope,
      instructions: validated.agent.instructions, modelId: validated.agent.modelId ?? "",
      window: windowOfPrompt(validated), sampleText: text,
    });
    if (!preview.assembly.fits) {
      throw new NexusError("PROMPT_TOO_LARGE", "The agent's prompt does not fit the model's context window. Shorten the instructions or choose a model with a larger window.", {
        context: { estimateTokens: preview.assembly.estimateTokens, limitTokens: preview.assembly.limitTokens, windowTokens: windowOfPrompt(validated).tokens, modelId: validated.agent.modelId ?? "" },
      });
    }
    return Math.ceil((preview.assembly.system.length + JSON.stringify(preview.assembly.toolsSent).length) / 3);
  }

  private async lock(ctx: TxContext, id: string): Promise<ConversationRow> {
    const row = (await ctx.tx.select().from(conversations).where(eq(conversations.id, id)).for("update").limit(1))[0];
    if (!row) throw notFound("Conversation");
    return row;
  }

  private async existingMessage(conversationId: string, clientMessageId: string): Promise<MessageRow | undefined> {
    return (await this.db.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, conversationId), eq(conversationMessages.clientMessageId, clientMessageId))).limit(1))[0];
  }

  private async outcomeOf(m: MessageRow): Promise<SendMessageResponse> {
    const turn = m.turnId ? (await this.db.select({ id: executions.id, n: executions.turnNumber }).from(executions).where(eq(executions.id, m.turnId)).limit(1))[0] : undefined;
    return { message: { id: m.id, ordinal: m.ordinal, status: m.status === "delivered" ? "delivered" : "pending" }, turn: turn?.n ? { id: turn.id, number: turn.n } : null };
  }

  /** `POST /agents/:agentId/conversations` (FR-001, FR-002): the conversation is created with its first message. */
  async create(ownerId: string, agentId: string, body: CreateConversationBody): Promise<CreateConversationResponse> {
    // a repeated create (same clientMessageId) returns the first outcome instead of a second conversation (R6)
    const dup = (
      await this.db
        .select({ m: conversationMessages, c: conversations })
        .from(conversationMessages)
        .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
        .where(and(eq(conversations.ownerId, ownerId), eq(conversations.agentId, agentId), eq(conversationMessages.clientMessageId, body.clientMessageId)))
        .limit(1)
    )[0];
    if (dup) {
      const out = await this.outcomeOf(dup.m);
      return { conversation: await this.queries.detailOf(dup.c), message: { id: dup.m.id, status: "delivered" }, turn: out.turn ?? { id: dup.c.activeTurnId ?? "", number: 1 } };
    }
    const validated = await this.core.validate(ownerId, agentId, { onDeleted: "agent_deleted" });
    const text = this.redaction.redact(body.text);
    assertFits(await this.promptFrameTokens(validated, text), windowOfModel(validated), [text]);

    const conversationId = uuidv7();
    const started = await this.evWriter.run(async (ctx) => {
      const [conv] = await ctx.tx
        .insert(conversations)
        .values({ id: conversationId, ownerId, agentId, title: autoTitle(text), titleSource: "auto" })
        .returning();
      if (!conv) throw new Error("conversation insert returned no row");
      await this.events.append(ctx, conv.id, "conversation.created", "user", { title: conv.title, agentId });
      const message = await this.acceptMessage(ctx, conv, text, body.clientMessageId, "delivered");
      const turn = await this.turns.startReplyTurn(ctx, conv, [message], validated);
      return { message, turn };
    });
    await this.core.admitOrFail(started.turn.turnId);
    const conv = await this.queries.owned(ownerId, conversationId);
    return { conversation: await this.queries.detailOf(conv), message: { id: started.message.id, status: "delivered" }, turn: { id: started.turn.turnId, number: started.turn.turnNumber } };
  }

  /** Stores an owner message as `pending` (it becomes `delivered` when a turn takes it) and announces it. */
  private async acceptMessage(ctx: TxContext, conv: ConversationRow, text: string, clientMessageId: string, willBe: "delivered" | "pending"): Promise<MessageRow> {
    const last = (await ctx.tx.select({ o: conversationMessages.ordinal }).from(conversationMessages).where(eq(conversationMessages.conversationId, conv.id)).orderBy(desc(conversationMessages.ordinal)).limit(1))[0];
    const [message] = await ctx.tx
      .insert(conversationMessages)
      .values({ id: uuidv7(), conversationId: conv.id, ordinal: (last?.o ?? 0) + 1, clientMessageId, text, status: "pending" })
      .returning();
    if (!message) throw new Error("message insert returned no row");
    await this.events.append(ctx, conv.id, "message.accepted", "user", { messageId: message.id, ordinal: message.ordinal, text: message.text, status: willBe });
    return message;
  }

  /** `POST /conversations/:id/messages` (FR-004, FR-011..FR-015). */
  async send(ownerId: string, conversationId: string, body: SendMessageBody): Promise<SendMessageResponse> {
    const conv0 = await this.queries.owned(ownerId, conversationId);
    const dup = await this.existingMessage(conv0.id, body.clientMessageId);
    if (dup) return this.outcomeOf(dup);
    const validated = await this.core.validate(ownerId, conv0.agentId, { onDeleted: "agent_deleted" });
    const text = this.redaction.redact(body.text);
    const window = windowOfModel(validated);
    const frameTokens = await this.promptFrameTokens(validated, text);

    const result = await this.evWriter.run(async (ctx) => {
      const conv = await this.lock(ctx, conversationId);
      const raced = (await ctx.tx.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, conv.id), eq(conversationMessages.clientMessageId, body.clientMessageId))).limit(1))[0];
      if (raced) return { duplicate: raced };
      const generating = (await ctx.tx.select({ id: conversationHandoffs.id }).from(conversationHandoffs).where(and(eq(conversationHandoffs.fromConversationId, conv.id), eq(conversationHandoffs.status, "generating"))).limit(1))[0];
      if (generating) throw new NexusError("INVALID_TRANSITION", HANDOFF_GENERATING_MESSAGE);
      const pending = await ctx.tx.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, conv.id), eq(conversationMessages.status, "pending"))).orderBy(asc(conversationMessages.ordinal));
      const active = conv.activeTurnId !== null;
      if (active && pending.length >= MAX_PENDING_MESSAGES) throw new NexusError("PENDING_QUEUE_FULL", `The agent already has ${String(MAX_PENDING_MESSAGES)} messages waiting. Let it catch up first.`, { context: { pending: MAX_PENDING_MESSAGES } });
      assertFits(conv.contextTokens > 0 ? conv.contextTokens : frameTokens, window, [...pending.map((m) => m.text), text]);

      const message = await this.acceptMessage(ctx, conv, text, body.clientMessageId, active ? "pending" : "delivered");
      if (active) {
        await ctx.tx.update(conversations).set({ lastActivityAt: new Date() }).where(eq(conversations.id, conv.id));
        this.events.publishSummary(ctx, conv.id);
        return { message, turn: null };
      }
      // no active turn: one turn starts with every pending message (a blocked hand-over) and this one, oldest first (FR-014)
      const turn = await this.turns.startReplyTurn(ctx, conv, [...pending, message], validated);
      return { message, turn };
    });
    if ("duplicate" in result) return this.outcomeOf(result.duplicate);
    if (result.turn) await this.core.admitOrFail(result.turn.turnId);
    return { message: { id: result.message.id, ordinal: result.message.ordinal, status: result.turn ? "delivered" : "pending" }, turn: result.turn ? { id: result.turn.turnId, number: result.turn.turnNumber } : null };
  }

  /** `PATCH /conversations/:id` (FR-003): rename (the owner's title wins over the automatic one) and/or archive. */
  async update(ownerId: string, conversationId: string, patch: ConversationPatch): Promise<ConversationSummary> {
    await this.queries.owned(ownerId, conversationId);
    const row = await this.evWriter.run(async (ctx) => {
      const conv = await this.lock(ctx, conversationId);
      const set: Partial<typeof conversations.$inferInsert> = {};
      const payload: { title?: string; titleSource?: "owner"; archived?: boolean } = {};
      if (patch.title !== undefined) {
        const title = this.redaction.redact(patch.title).trim();
        set.title = title;
        set.titleSource = "owner";
        payload.title = title;
        payload.titleSource = "owner";
      }
      if (patch.archived !== undefined) {
        set.archivedAt = patch.archived ? (conv.archivedAt ?? new Date()) : null;
        payload.archived = patch.archived;
      }
      const [updated] = await ctx.tx.update(conversations).set(set).where(eq(conversations.id, conv.id)).returning();
      await this.events.append(ctx, conv.id, "conversation.updated", "user", payload);
      this.events.publishSummary(ctx, conv.id);
      return updated ?? conv;
    });
    return this.queries.summary(row);
  }

  /** `POST /conversations/:id/resume`: start a turn with the pending messages after a `continue_blocked` note (same refusals as a send). */
  async resume(ownerId: string, conversationId: string): Promise<ResumeConversationResponse> {
    const conv0 = await this.queries.owned(ownerId, conversationId);
    const validated = await this.core.validate(ownerId, conv0.agentId, { onDeleted: "agent_deleted" });
    const window = windowOfModel(validated);
    const started = await this.evWriter.run(async (ctx) => {
      const conv = await this.lock(ctx, conversationId);
      if (conv.activeTurnId !== null) throw new NexusError("INVALID_TRANSITION", "The agent is still replying");
      const pending = await ctx.tx.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, conv.id), eq(conversationMessages.status, "pending"))).orderBy(asc(conversationMessages.ordinal));
      if (pending.length === 0) throw new NexusError("INVALID_TRANSITION", "There are no waiting messages to continue with");
      assertFits(conv.contextTokens, window, pending.map((m) => m.text));
      return this.turns.startReplyTurn(ctx, conv, pending, validated);
    });
    await this.core.admitOrFail(started.turnId);
    return { turn: { id: started.turnId, number: started.turnNumber } };
  }
}

const windowOfPrompt = (v: ValidatedSubmission): { tokens: number | null; source: "provider" | "runtime_probe" | "assumed_default" | null } =>
  v.model?.contextWindow ? { tokens: v.model.contextWindow, source: (v.model.contextWindowSource as "provider" | "runtime_probe" | "assumed_default" | null) ?? "provider" } : { tokens: null, source: null };
