import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { MAX_TITLE_CHARS, type Handoff, type HandoffConfirmBody, type HandoffConfirmResponse, type HandoffCreateBody } from "@nexus/contracts";
import { HANDOFF_PROMPT, HANDOFF_TASK_TEXT, uuidv7 } from "@nexus/domain";
import { and, desc, eq } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agents, conversationHandoffs, conversations } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { CancelService } from "../executions/cancel.service.js";
import { EventWriterService, type TxContext } from "../executions/event-writer.service.js";
import type { ExecutionRow } from "../executions/execution-mapper.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import { SubmissionCore } from "../executions/submission-core.js";
import { ConversationEventsService } from "./conversation-events.service.js";
import { ConversationsQueryService, toHandoff } from "./conversations-query.service.js";
import { AGENT_DELETED_MESSAGE, type ConversationRow } from "./shared.js";

type HandoffRow = typeof conversationHandoffs.$inferSelect;

const MAX_NOTE_CHARS = 20_000;
const TERMINAL_FAILURE_MESSAGE = "The agent did not finish the handoff note. Try again, or write it yourself.";

/**
 * Handoff (spec 003, FR-025..FR-027): a long conversation is continued in a NEW one that starts from a note. The agent writes the
 * draft in a `handoff` turn (a normal execution with no tools at all, so it cannot act), the owner reviews and edits it, and only the
 * confirmed text carries over. The handoff turn is never part of either conversation's model context.
 *
 * LOCK ORDER (R6): the handoff turn's execution row before the conversation row; the terminal hook already holds the execution.
 */
@Injectable()
export class HandoffService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly evWriter: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(SubmissionCore) private readonly core: SubmissionCore,
    @Inject(CancelService) private readonly cancelService: CancelService,
    @Inject(ConversationEventsService) private readonly events: ConversationEventsService,
    @Inject(ConversationsQueryService) private readonly queries: ConversationsQueryService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
  ) {}

  onModuleInit(): void {
    this.lifecycle.registerTerminalHook((ctx, row) => this.onTerminal(ctx, row));
  }

  private async lockConversation(ctx: TxContext, id: string): Promise<ConversationRow> {
    const row = (await ctx.tx.select().from(conversations).where(eq(conversations.id, id)).for("update").limit(1))[0];
    if (!row) throw notFound("Conversation");
    return row;
  }

  private async owned(ownerId: string, conversationId: string, handoffId: string): Promise<HandoffRow> {
    await this.queries.owned(ownerId, conversationId);
    const row = (await this.db.select().from(conversationHandoffs).where(and(eq(conversationHandoffs.id, handoffId), eq(conversationHandoffs.fromConversationId, conversationId))).limit(1))[0];
    if (!row) throw notFound("Handoff");
    return row;
  }

  private async publish(ctx: TxContext, conversationId: string, row: HandoffRow, turnId?: string): Promise<void> {
    const wire = toHandoff(row);
    await this.events.append(ctx, conversationId, "handoff.changed", "platform", { ...wire, draft: wire.draft }, turnId);
    this.events.publishSummary(ctx, conversationId);
  }

  /** `POST /conversations/:id/handoffs`. */
  async create(ownerId: string, conversationId: string, body: HandoffCreateBody): Promise<Handoff> {
    const conv0 = await this.queries.owned(ownerId, conversationId);
    // the same checks as a send (agent exists, enabled, configured, credential, tools, grants) — except the window: a full conversation is exactly why we are here
    const validated = await this.core.validate(ownerId, conv0.agentId, { onDeleted: "agent_deleted" });

    const started = await this.evWriter.run(async (ctx) => {
      const conv = await this.lockConversation(ctx, conversationId);
      if (conv.activeTurnId !== null) throw new NexusError("INVALID_TRANSITION", "The agent is still replying. Wait for it or stop it first.");
      const open = await ctx.tx.select().from(conversationHandoffs).where(and(eq(conversationHandoffs.fromConversationId, conv.id), eq(conversationHandoffs.status, "generating"))).limit(1);
      if (open[0]) throw new NexusError("INVALID_TRANSITION", "A handoff note is already being written for this conversation");
      // a ready draft that was never confirmed is superseded by this one
      const stale = await ctx.tx.select().from(conversationHandoffs).where(and(eq(conversationHandoffs.fromConversationId, conv.id), eq(conversationHandoffs.status, "ready")));
      for (const s of stale) {
        const [cancelled] = await ctx.tx.update(conversationHandoffs).set({ status: "cancelled", decidedAt: new Date() }).where(eq(conversationHandoffs.id, s.id)).returning();
        if (cancelled) await this.publish(ctx, conv.id, cancelled);
      }

      const id = uuidv7();
      if (body.mode === "manual") {
        const [row] = await ctx.tx.insert(conversationHandoffs).values({ id, fromConversationId: conv.id, mode: "manual", status: "ready", draft: "" }).returning();
        if (!row) throw new Error("handoff insert returned no row");
        await this.publish(ctx, conv.id, row);
        return { row, turnId: null as string | null };
      }

      const turnNumber = conv.nextTurnNumber;
      const turnId = await this.core.insertExecution(ctx, validated, {
        task: HANDOFF_TASK_TEXT,
        leaseMode: "deferred",
        conversation: { id: conv.id, turnNumber, kind: "handoff" },
        initialEntries: [{ role: "user", content: [{ type: "text", text: HANDOFF_PROMPT }] }],
        noTools: true,
        auditDetails: { conversationId: conv.id, turnNumber, kind: "handoff", handoffId: id },
      });
      // a handoff turn does not take the conversation's active-turn slot: sends are refused while it generates, by the handoff row
      await ctx.tx.update(conversations).set({ nextTurnNumber: turnNumber + 1, lastActivityAt: new Date() }).where(eq(conversations.id, conv.id));
      const [row] = await ctx.tx.insert(conversationHandoffs).values({ id, fromConversationId: conv.id, mode: "agent", status: "generating", turnId }).returning();
      if (!row) throw new Error("handoff insert returned no row");
      await this.events.append(ctx, conv.id, "turn.started", "platform", { turnId, turnNumber, kind: "handoff" }, turnId);
      await this.publish(ctx, conv.id, row, turnId);
      return { row, turnId };
    });
    if (started.turnId) await this.core.admitOrFail(started.turnId);
    return toHandoff(started.row);
  }

  async get(ownerId: string, conversationId: string, handoffId: string): Promise<Handoff> {
    return toHandoff(await this.owned(ownerId, conversationId, handoffId));
  }

  /** `POST …/cancel`: a generating note is cancelled together with its turn; a ready draft is simply dropped. */
  async cancel(ownerId: string, conversationId: string, handoffId: string): Promise<Handoff> {
    const first = await this.owned(ownerId, conversationId, handoffId);
    const outcome = await this.evWriter.run(async (ctx) => {
      // execution first (R6), then the conversation
      const exec = first.turnId ? await this.lifecycle.lock(ctx.tx, first.turnId) : null;
      await this.lockConversation(ctx, conversationId);
      const current = (await ctx.tx.select().from(conversationHandoffs).where(eq(conversationHandoffs.id, handoffId)).limit(1))[0];
      if (!current) throw notFound("Handoff");
      if (current.status === "cancelled") return { row: current, signal: false, turnId: null as string | null };
      if (current.status !== "generating" && current.status !== "ready") throw new NexusError("INVALID_TRANSITION", `This handoff is already ${current.status}`);
      const [row] = await ctx.tx.update(conversationHandoffs).set({ status: "cancelled", decidedAt: new Date() }).where(eq(conversationHandoffs.id, handoffId)).returning();
      if (!row) throw notFound("Handoff");
      let signal = false;
      if (exec && current.status === "generating") signal = (await this.cancelService.cancelLocked(ctx, ownerId, exec)).signal;
      await this.publish(ctx, conversationId, row, exec?.id);
      return { row, signal, turnId: exec?.id ?? null };
    });
    if (outcome.signal && outcome.turnId) await this.cancelService.signalCancel(outcome.turnId);
    return toHandoff(outcome.row);
  }

  /** `POST …/confirm` (FR-027): creates the new conversation, seeded with the (edited) note, linked both ways. */
  async confirm(ownerId: string, conversationId: string, handoffId: string, body: HandoffConfirmBody): Promise<HandoffConfirmResponse> {
    const first = await this.owned(ownerId, conversationId, handoffId);
    if (first.status !== "ready") throw new NexusError("INVALID_TRANSITION", `Only a handoff that is ready can be confirmed (it is ${first.status})`);
    const note = this.redaction.redact(body.note).trim().slice(0, MAX_NOTE_CHARS);
    if (note.length === 0) throw new NexusError("VALIDATION_FAILED", "The handoff note is empty", { issues: [{ path: ["note"], message: "empty" }] });

    const newId = await this.evWriter.run(async (ctx) => {
      const old = await this.lockConversation(ctx, conversationId);
      const current = (await ctx.tx.select().from(conversationHandoffs).where(eq(conversationHandoffs.id, handoffId)).for("update").limit(1))[0];
      if (!current || current.status !== "ready") throw new NexusError("INVALID_TRANSITION", "This handoff is no longer ready");
      const agent = (await ctx.tx.select({ deletedAt: agents.deletedAt }).from(agents).where(eq(agents.id, old.agentId)).limit(1))[0];
      if (!agent || agent.deletedAt) throw new NexusError("AGENT_DELETED", AGENT_DELETED_MESSAGE);

      const title = body.title !== undefined ? this.redaction.redact(body.title).trim() : continuationTitle(old.title);
      const id = uuidv7();
      await ctx.tx.insert(conversations).values({
        id, ownerId, agentId: old.agentId, title, titleSource: body.title !== undefined ? "owner" : "auto", seedNote: note, continuesFromId: old.id,
      });
      await ctx.tx.update(conversations).set({ continuedById: id, lastActivityAt: new Date() }).where(eq(conversations.id, old.id));
      const [row] = await ctx.tx.update(conversationHandoffs).set({ status: "confirmed", toConversationId: id, decidedAt: new Date() }).where(eq(conversationHandoffs.id, handoffId)).returning();
      if (!row) throw notFound("Handoff");

      await this.events.append(ctx, id, "conversation.created", "user", { title, agentId: old.agentId, continuesFromId: old.id });
      await this.events.append(ctx, id, "note.added", "platform", { kind: "handoff_from", conversationId: old.id, title: old.title });
      await this.events.append(ctx, old.id, "note.added", "platform", { kind: "handoff_to", conversationId: id, title });
      await this.publish(ctx, old.id, row);
      this.events.publishSummary(ctx, id);
      return id;
    });
    return { conversation: await this.queries.detailOf(await this.queries.owned(ownerId, newId)) };
  }

  /**
   * End of a handoff turn (inside the terminal transaction, execution already locked). The turn is never sealed into the conversation:
   * only the draft survives, as text on the handoff row.
   */
  private async onTerminal(ctx: TxContext, row: ExecutionRow): Promise<void> {
    if (row.conversationId === null || row.turnKind !== "handoff") return;
    const conv = await this.lockConversation(ctx, row.conversationId);
    await this.events.append(ctx, conv.id, "turn.ended", "platform", { turnId: row.id, state: row.state, usedTools: false, ...(row.error ? { error: { code: row.error.code, message: row.error.message } } : {}) }, row.id);

    const handoff = (await ctx.tx.select().from(conversationHandoffs).where(eq(conversationHandoffs.turnId, row.id)).orderBy(desc(conversationHandoffs.createdAt)).limit(1))[0];
    if (handoff?.status === "generating") {
      const set: Partial<HandoffRow> =
        row.state === "completed"
          ? { status: "ready", draft: this.redaction.redact(row.result ?? "").trim().slice(0, MAX_NOTE_CHARS), decidedAt: null }
          : row.state === "cancelled"
            ? { status: "cancelled", decidedAt: new Date() }
            : { status: "failed", error: { code: row.error?.code ?? "TURN_NOT_COMPLETED", message: row.error?.message ?? TERMINAL_FAILURE_MESSAGE }, decidedAt: new Date() };
      const [updated] = await ctx.tx.update(conversationHandoffs).set(set).where(eq(conversationHandoffs.id, handoff.id)).returning();
      if (updated) await this.publish(ctx, conv.id, updated, row.id);
    }
    await ctx.tx.update(conversations).set({ lastActivityAt: new Date() }).where(eq(conversations.id, conv.id));
    this.events.publishSummary(ctx, conv.id);
    // sends were refused while the note was generating: nothing waits, so there is no hand-over here
  }
}

const continuationTitle = (title: string): string => {
  const prefix = "Continued: ";
  const chars = Array.from(title);
  const room = MAX_TITLE_CHARS - prefix.length;
  return `${prefix}${chars.length > room ? `${chars.slice(0, room - 1).join("").trimEnd()}…` : title}`;
};
