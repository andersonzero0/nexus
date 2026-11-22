import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { TranscriptEntry } from "@nexus/contracts";
import { contextTokensOf, diffAgentSnapshots, sealTranscript } from "@nexus/domain";
import { and, asc, count, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { NexusError } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agents, conversationMessages, conversations, executions, toolInvocations, transcriptEntries } from "../../infra/db/schema/index.js";
import type { TxContext } from "../executions/event-writer.service.js";
import type { ExecutionRow } from "../executions/execution-mapper.js";
import { AgentsService } from "../agents/agents.service.js";
import { ProvidersService } from "../providers/providers.service.js";
import { LifecycleService, type StepCompletedInfo } from "../executions/lifecycle.service.js";
import { SubmissionCore, type ValidatedSubmission } from "../executions/submission-core.js";
import { ConversationEventsService } from "./conversation-events.service.js";
import { ConversationsQueryService } from "./conversations-query.service.js";
import { assertFits, windowOfModel, type ConversationRow, type MessageRow } from "./shared.js";

/** Tokens per char is stored with 6 decimals; implausible ratios (a provider quirk) are not used for calibration. */
const MAX_TOKENS_PER_CHAR = 4;
const REPROBE_DEBOUNCE_MS = 60_000;

/**
 * Turns (spec 003): every reply is a normal execution created through the shared submission core, so limits, approvals, audit,
 * recovery and redaction are exactly the task path (FR-010). This service creates them and, through the execution registries,
 * reacts to their steps and their end inside the same transactions (R4).
 *
 * LOCK ORDER (R6): execution row(s) before the conversation row. The hooks run with the execution already locked.
 */
@Injectable()
export class TurnsService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(SubmissionCore) private readonly core: SubmissionCore,
    @Inject(ConversationEventsService) private readonly events: ConversationEventsService,
    @Inject(ConversationsQueryService) private readonly queries: ConversationsQueryService,
    @Inject(ProvidersService) private readonly providers: ProvidersService,
    @Inject(AgentsService) private readonly agents: AgentsService,
  ) {}

  /** Credential → when its windows were last re-probed (R10: at most once a minute). */
  private readonly lastReprobe = new Map<string, number>();

  onModuleInit(): void {
    this.lifecycle.registerTerminalHook((ctx, row) => this.onTerminal(ctx, row));
    this.lifecycle.registerStepCompletedHook((ctx, row, info) => this.onStepCompleted(ctx, row, info));
  }

  /**
   * Creates the next reply turn of a LOCKED conversation with `messages` (oldest first) as its starting entries, marks them
   * delivered and announces everything. The caller admits the turn after the transaction commits (`core.admitOrFail`).
   */
  async startReplyTurn(ctx: TxContext, conv: ConversationRow, messages: readonly MessageRow[], validated: ValidatedSubmission): Promise<{ turnId: string; turnNumber: number }> {
    const first = messages[0];
    if (!first) throw new Error("startReplyTurn needs at least one message");
    const turnNumber = conv.nextTurnNumber;
    const entries: TranscriptEntry[] = messages.map((m) => ({ role: "user", content: [{ type: "text", text: m.text }] }));
    const turnId = await this.core.insertExecution(ctx, validated, {
      task: first.text,
      leaseMode: "deferred",
      conversation: { id: conv.id, turnNumber, kind: "reply" },
      initialEntries: entries,
      auditDetails: { conversationId: conv.id, turnNumber, kind: "reply" },
    });
    const now = new Date();
    await ctx.tx.update(conversations).set({ activeTurnId: turnId, nextTurnNumber: turnNumber + 1, lastActivityAt: now }).where(eq(conversations.id, conv.id));
    await ctx.tx
      .update(conversationMessages)
      .set({ status: "delivered", turnId, deliveredAt: now, deliveredStepIndex: null })
      .where(inArray(conversationMessages.id, messages.map((m) => m.id)));
    // the turn's own timeline shows where each owner message entered it (FR-013)
    for (const m of messages) await ctx.emit(turnId, { type: "conversation.message_delivered", actor: "user", payload: { messageId: m.id, ordinal: m.ordinal, text: m.text, stepIndex: null } });
    await this.events.append(ctx, conv.id, "message.delivered", "platform", { messageIds: messages.map((m) => m.id), turnId, stepIndex: null }, turnId);
    await this.noteAgentChange(ctx, conv.id, turnId, turnNumber);
    await this.events.append(ctx, conv.id, "turn.started", "platform", { turnId, turnNumber, kind: "reply" }, turnId);
    this.events.publishSummary(ctx, conv.id);
    return { turnId, turnNumber };
  }

  /** FR-020: when the agent changed since the previous reply, say so (aspects only, never values) before the new turn starts. */
  private async noteAgentChange(ctx: TxContext, conversationId: string, turnId: string, turnNumber: number): Promise<void> {
    const prev = (await ctx.tx.select({ snap: executions.agentSnapshot }).from(executions).where(and(eq(executions.conversationId, conversationId), eq(executions.turnKind, "reply"), lt(executions.turnNumber, turnNumber))).orderBy(desc(executions.turnNumber)).limit(1))[0];
    const cur = (await ctx.tx.select({ snap: executions.agentSnapshot }).from(executions).where(eq(executions.id, turnId)).limit(1))[0];
    if (!prev || !cur) return;
    const aspects = diffAgentSnapshots(prev.snap, cur.snap);
    if (aspects.length > 0) await this.events.append(ctx, conversationId, "note.added", "platform", { kind: "agent_changed", aspects }, turnId);
  }

  // ---- registries ----------------------------------------------------------------------------------------------

  /** Per step of a turn: the context meter (R9) and the running cost. The execution row is locked by `completeStep`. */
  private async onStepCompleted(ctx: TxContext, row: ExecutionRow, info: StepCompletedInfo): Promise<void> {
    if (row.conversationId === null) return;
    const set: Partial<typeof conversations.$inferInsert> = {};
    const ratio = info.promptChars !== undefined && info.promptChars > 0 && info.usage.inputTokens > 0 ? info.usage.inputTokens / info.promptChars : undefined;
    if (row.turnKind === "reply") {
      set.contextTokens = contextTokensOf(info.usage);
      set.contextModelId = info.modelIdUsed;
      if (ratio !== undefined && ratio <= MAX_TOKENS_PER_CHAR) set.tokensPerChar = ratio.toFixed(6);
    }
    if (info.costUsd === null) set.costPartial = true;
    const [conv] = await ctx.tx
      .update(conversations)
      .set({ ...set, ...(info.costUsd !== null ? { costUsd: sql`${conversations.costUsd} + ${info.costUsd}` } : {}) })
      .where(eq(conversations.id, row.conversationId))
      .returning();
    if (!conv) return;
    const meter = await this.queries.meterOf(ctx.tx, conv);
    await this.events.append(ctx, conv.id, "meter.changed", "platform", meter, row.id);
    this.events.publishSummary(ctx, conv.id);
    // an assumed window may be wrong (the model was loaded with another num_ctx since): look again, debounced, after the commit
    if (row.turnKind === "reply" && meter.windowSource === "assumed_default") ctx.afterCommit(() => void this.reprobeWindow(conv.agentId));
  }

  private async reprobeWindow(agentId: string): Promise<void> {
    try {
      const agent = (await this.db.select({ credential: agents.providerCredentialId }).from(agents).where(eq(agents.id, agentId)).limit(1))[0];
      if (!agent?.credential) return;
      const last = this.lastReprobe.get(agent.credential) ?? 0;
      if (Date.now() - last < REPROBE_DEBOUNCE_MS) return;
      this.lastReprobe.set(agent.credential, Date.now());
      await this.providers.refreshWindows(agent.credential);
    } catch {
      // best effort: the window stays as it was
    }
  }

  /**
   * Inside the terminal-state transaction of a turn (R4): seal the transcript so no tool call lacks an outcome (FR-029), release
   * the conversation, update what history needs, announce the end, and hand pending messages to the next turn.
   */
  private async onTerminal(ctx: TxContext, row: ExecutionRow): Promise<void> {
    if (row.conversationId === null || row.turnKind !== "reply") return;
    // execution is locked by the caller; now the conversation (lock order R6)
    const conv = (await ctx.tx.select().from(conversations).where(eq(conversations.id, row.conversationId)).for("update").limit(1))[0];
    if (!conv) return;

    await this.seal(ctx, row);
    const rejectedIds = await this.contextOverflow(ctx, conv, row);
    const [tools] = await ctx.tx.select({ n: count() }).from(toolInvocations).where(eq(toolInvocations.executionId, row.id));
    const usedTools = (tools?.n ?? 0) > 0;
    const now = new Date();
    const [updated] = await ctx.tx
      .update(conversations)
      .set({
        ...(conv.activeTurnId === row.id ? { activeTurnId: null } : {}),
        lastActivityAt: now,
        ...(usedTools ? { toolTurns: sql`${conversations.toolTurns} + 1`, lastToolTurnAt: now } : {}),
      })
      .where(eq(conversations.id, conv.id))
      .returning();
    let fresh = updated ?? conv;
    await this.events.append(ctx, conv.id, "turn.ended", "platform", { turnId: row.id, state: row.state, usedTools, ...(row.error ? { error: { code: row.error.code, message: row.error.message } } : {}) }, row.id);
    if (rejectedIds !== null) await this.events.append(ctx, conv.id, "turn.rejected", "platform", { turnId: row.id, messageIds: rejectedIds, code: "CONTEXT_WINDOW_EXCEEDED" }, row.id);
    if (rejectedIds === null && row.state === "failed" && row.error?.code === "CONTEXT_WINDOW_EXCEEDED") {
      // the reply overflowed the window after it had produced output: the turn stays in the context, which is now full (FR-028)
      const limit = (await this.queries.meterOf(ctx.tx, fresh)).limitTokens;
      if (limit !== null && fresh.contextTokens < limit) fresh = (await ctx.tx.update(conversations).set({ contextTokens: limit }).where(eq(conversations.id, conv.id)).returning())[0] ?? fresh;
    }
    await this.events.append(ctx, conv.id, "meter.changed", "platform", await this.queries.meterOf(ctx.tx, fresh), row.id);
    this.events.publishSummary(ctx, conv.id);

    await this.handOver(ctx, fresh);
  }

  /**
   * A reply that failed with `CONTEXT_WINDOW_EXCEEDED` before any assistant entry produced nothing: it is left out of every later context
   * and its starting messages are reported so the UI can put their text back (FR-028). Returns their ids, or null when this is not that case.
   */
  private async contextOverflow(ctx: TxContext, conv: ConversationRow, row: ExecutionRow): Promise<string[] | null> {
    if (row.state !== "failed" || row.error?.code !== "CONTEXT_WINDOW_EXCEEDED") return null;
    const [assistant] = await ctx.tx.select({ n: count() }).from(transcriptEntries).where(and(eq(transcriptEntries.executionId, row.id), eq(transcriptEntries.role, "assistant")));
    if ((assistant?.n ?? 0) > 0) return null;
    await ctx.tx.update(executions).set({ excludedFromContext: true }).where(eq(executions.id, row.id));
    const messages = await ctx.tx.select({ id: conversationMessages.id }).from(conversationMessages).where(and(eq(conversationMessages.conversationId, conv.id), eq(conversationMessages.turnId, row.id))).orderBy(asc(conversationMessages.ordinal));
    return messages.map((m) => m.id);
  }

  /** A turn that ends mid-call must not leave an assistant tool call without a result: append the synthetic outcomes (FR-029). */
  private async seal(ctx: TxContext, row: ExecutionRow): Promise<void> {
    const last = (await ctx.tx.select({ role: transcriptEntries.role, content: transcriptEntries.content }).from(transcriptEntries).where(eq(transcriptEntries.executionId, row.id)).orderBy(desc(transcriptEntries.version)).limit(1))[0];
    const invocations = await ctx.tx.select({ toolCallId: toolInvocations.toolCallId, status: toolInvocations.status }).from(toolInvocations).where(eq(toolInvocations.executionId, row.id));
    const sealed = sealTranscript(last ? { role: last.role as TranscriptEntry["role"], content: last.content } : undefined, invocations.map((i) => ({ toolCallId: i.toolCallId, status: i.status as never })));
    if (!sealed) return;
    const version = row.transcriptVersion + 1;
    await ctx.tx.insert(transcriptEntries).values({ executionId: row.id, version, role: sealed.role, content: sealed.content });
    await ctx.tx.update(executions).set({ transcriptVersion: version }).where(eq(executions.id, row.id));
  }

  /**
   * Messages sent while the turn worked and not delivered at a step boundary start the next turn in the same transaction that
   * ended this one (FR-012). If the agent cannot run, they stay pending and a note says why (FR-014).
   */
  async handOver(ctx: TxContext, conv: ConversationRow): Promise<void> {
    const pending = await ctx.tx.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, conv.id), eq(conversationMessages.status, "pending"))).orderBy(asc(conversationMessages.ordinal));
    if (pending.length === 0) return;
    // the agent is being deleted (its turns were just stopped): the waiting messages are discarded by the deletion, not handed to a new turn
    if (this.agents.isDeleting(conv.agentId)) return;
    let validated: ValidatedSubmission;
    try {
      validated = await this.core.validate(conv.ownerId, conv.agentId, { onDeleted: "agent_deleted" });
    } catch (e) {
      // a deleted agent's pending messages are discarded by the deletion handler; anything else is a visible, resumable block
      if (e instanceof NexusError && e.code !== "AGENT_DELETED") await this.events.append(ctx, conv.id, "note.added", "platform", { kind: "continue_blocked", code: e.code, message: e.message });
      return;
    }
    try {
      assertFits(conv.contextTokens, windowOfModel(validated), pending.map((m) => m.text));
    } catch (e) {
      // the waiting messages would not fit any more: they stay pending, Resume refuses the same way, Stop gives the texts back (FR-028, R4)
      if (e instanceof NexusError) await this.events.append(ctx, conv.id, "note.added", "platform", { kind: "continue_blocked", code: e.code, message: e.message });
      return;
    }
    const { turnId } = await this.startReplyTurn(ctx, conv, pending, validated);
    ctx.afterCommit(() => {
      void this.core.admitOrFail(turnId).catch(() => undefined);
    });
  }
}
