import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import {
  CHAT_EVENT_TYPES,
  type ContextMeter,
  type ConversationDetail,
  type ConversationEventsQuery,
  type ConversationListQuery,
  type ConversationStatus,
  type ConversationSummary,
  type ConversationTurn,
  type ExecutionState,
  type Handoff,
  type Page,
  type TurnsPage,
  type TurnsQuery,
} from "@nexus/contracts";
import { MAX_PENDING_MESSAGES, computeMeter } from "@nexus/domain";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agents, conversationHandoffs, conversationMessages, conversations, executionEvents, executions, modelCatalogEntries, toolInvocations } from "../../infra/db/schema/index.js";
import { SubmissionCore } from "../executions/submission-core.js";
import { CONVERSATION_EVENT_SOURCE, type ConversationEventSource, type WireEvent } from "../realtime/event-source.js";
import { ConversationEventsService } from "./conversation-events.service.js";
import { AGENT_DELETED_MESSAGE, HANDOFF_GENERATING_MESSAGE, UNKNOWN_WINDOW, decodeCursor, encodeCursor, type ConversationRow, type ModelWindow } from "./shared.js";

const ACTIVE_STATES: readonly string[] = ["queued", "initializing", "running", "waiting_for_approval", "paused"];

type HandoffRow = typeof conversationHandoffs.$inferSelect;
export const toHandoff = (h: HandoffRow): Handoff => ({
  id: h.id,
  mode: h.mode as Handoff["mode"],
  status: h.status as Handoff["status"],
  // the draft is only shown once the agent has finished writing it
  draft: h.status === "generating" ? null : h.draft,
  error: h.error,
  turnId: h.turnId,
  toConversationId: h.toConversationId,
  createdAt: h.createdAt.toISOString(),
});

/** Read side of conversations (spec 003): summaries, detail, turns, events. Owner-scoped: another owner's id is a 404. */
@Injectable()
export class ConversationsQueryService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ConversationEventsService) private readonly events: ConversationEventsService,
    @Inject(SubmissionCore) private readonly core: SubmissionCore,
    @Inject(CONVERSATION_EVENT_SOURCE) private readonly eventSource: ConversationEventSource,
  ) {}

  onModuleInit(): void {
    this.events.setSummaryBuilder((id) => this.summaryById(id));
  }

  async owned(ownerId: string, id: string, db: DbOrTx = this.db): Promise<ConversationRow> {
    const row = (await db.select().from(conversations).where(and(eq(conversations.id, id), eq(conversations.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Conversation");
    return row;
  }

  /** The window of the agent's CURRENT model (R10). A window without a recorded source is the provider's own (legacy rows). */
  async windowOf(db: DbOrTx, agentId: string): Promise<ModelWindow> {
    const agent = (await db.select({ credential: agents.providerCredentialId, model: agents.modelId }).from(agents).where(eq(agents.id, agentId)).limit(1))[0];
    if (!agent?.credential || !agent.model) return UNKNOWN_WINDOW;
    const entry = (await db.select({ w: modelCatalogEntries.contextWindow, s: modelCatalogEntries.contextWindowSource }).from(modelCatalogEntries).where(and(eq(modelCatalogEntries.providerCredentialId, agent.credential), eq(modelCatalogEntries.modelId, agent.model))).limit(1))[0];
    if (!entry?.w) return UNKNOWN_WINDOW;
    return { windowTokens: entry.w, windowSource: (entry.s as ModelWindow["windowSource"]) ?? "provider" };
  }

  async meterOf(db: DbOrTx, conv: ConversationRow): Promise<ContextMeter> {
    const w = await this.windowOf(db, conv.agentId);
    return computeMeter({
      usedTokens: conv.contextTokens,
      windowTokens: w.windowTokens,
      windowSource: w.windowSource,
      costUsd: Number(conv.costUsd),
      costPartial: conv.costPartial,
      measuredModelId: conv.contextModelId,
    });
  }

  private async statusOf(db: DbOrTx, conv: ConversationRow, agentDeleted: boolean): Promise<{ status: ConversationStatus; active: { id: string; number: number; kind: "reply" | "handoff"; state: ExecutionState } | null }> {
    let active: { id: string; number: number; kind: "reply" | "handoff"; state: ExecutionState } | null = null;
    if (conv.activeTurnId) {
      const t = (await db.select({ id: executions.id, n: executions.turnNumber, k: executions.turnKind, s: executions.state }).from(executions).where(eq(executions.id, conv.activeTurnId)).limit(1))[0];
      if (t && ACTIVE_STATES.includes(t.s) && t.n !== null && t.k !== null) active = { id: t.id, number: t.n, kind: t.k as "reply" | "handoff", state: t.s as ExecutionState };
    }
    const status: ConversationStatus = agentDeleted ? "closed" : active ? (active.state === "waiting_for_approval" ? "waiting_for_approval" : "replying") : "idle";
    return { status, active };
  }

  private async pendingCount(db: DbOrTx, conversationId: string): Promise<number> {
    const [r] = await db.select({ n: count() }).from(conversationMessages).where(and(eq(conversationMessages.conversationId, conversationId), eq(conversationMessages.status, "pending")));
    return r?.n ?? 0;
  }

  async summary(conv: ConversationRow, db: DbOrTx = this.db): Promise<ConversationSummary> {
    const agent = (await db.select({ id: agents.id, name: agents.name, deletedAt: agents.deletedAt }).from(agents).where(eq(agents.id, conv.agentId)).limit(1))[0];
    const { status } = await this.statusOf(db, conv, agent?.deletedAt != null);
    return {
      id: conv.id,
      agent: { id: conv.agentId, name: agent?.name ?? "", deleted: agent?.deletedAt != null },
      title: conv.title,
      titleSource: conv.titleSource as "auto" | "owner",
      status,
      archived: conv.archivedAt !== null,
      createdAt: conv.createdAt.toISOString(),
      lastActivityAt: conv.lastActivityAt.toISOString(),
      pendingCount: await this.pendingCount(db, conv.id),
      meter: await this.meterOf(db, conv),
    };
  }

  async summaryById(id: string): Promise<ConversationSummary | null> {
    const conv = (await this.db.select().from(conversations).where(eq(conversations.id, id)).limit(1))[0];
    return conv ? this.summary(conv) : null;
  }

  async list(ownerId: string, agentId: string, q: ConversationListQuery): Promise<Page<ConversationSummary>> {
    return this.page(ownerId, q, agentId);
  }

  /** The owner's conversations over all agents, newest activity first (the sidebar's "Recent"; read-only). */
  async listRecent(ownerId: string, q: ConversationListQuery): Promise<Page<ConversationSummary>> {
    return this.page(ownerId, q, undefined);
  }

  private async page(ownerId: string, q: ConversationListQuery, agentId: string | undefined): Promise<Page<ConversationSummary>> {
    const conds = [eq(conversations.ownerId, ownerId), q.archived ? isNotNull(conversations.archivedAt) : isNull(conversations.archivedAt)];
    if (agentId !== undefined) conds.push(eq(conversations.agentId, agentId));
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      if (!c) throw new NexusError("VALIDATION_FAILED", "Invalid cursor", { issues: [{ path: ["cursor"], message: "invalid" }] });
      const after = or(lt(conversations.lastActivityAt, c.t), and(eq(conversations.lastActivityAt, c.t), lt(conversations.id, c.id)));
      if (after) conds.push(after);
    }
    const rows = await this.db.select().from(conversations).where(and(...conds)).orderBy(desc(conversations.lastActivityAt), desc(conversations.id)).limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: await Promise.all(page.map((r) => this.summary(r))), nextCursor: rows.length > q.limit && last ? encodeCursor(last.lastActivityAt, last.id) : null };
  }

  /** Why a send would be refused right now (not counting the context window, which depends on the message). */
  private async sendBlock(conv: ConversationRow, agentDeleted: boolean, pending: number): Promise<ConversationDetail["sendBlockedReason"]> {
    if (agentDeleted) return { code: "AGENT_DELETED", message: AGENT_DELETED_MESSAGE };
    const generating = (await this.db.select({ id: conversationHandoffs.id }).from(conversationHandoffs).where(and(eq(conversationHandoffs.fromConversationId, conv.id), eq(conversationHandoffs.status, "generating"))).limit(1))[0];
    if (generating) return { code: "INVALID_TRANSITION", message: HANDOFF_GENERATING_MESSAGE };
    try {
      await this.core.validate(conv.ownerId, conv.agentId, { onDeleted: "agent_deleted" });
    } catch (e) {
      if (e instanceof NexusError) return { code: e.code, message: e.message };
      throw e;
    }
    if (pending >= MAX_PENDING_MESSAGES) return { code: "PENDING_QUEUE_FULL", message: `The agent has ${String(MAX_PENDING_MESSAGES)} messages waiting. Let it catch up first.` };
    return null;
  }

  async detail(ownerId: string, id: string): Promise<ConversationDetail> {
    return this.detailOf(await this.owned(ownerId, id));
  }

  async detailOf(conv: ConversationRow, db: DbOrTx = this.db): Promise<ConversationDetail> {
    const summary = await this.summary(conv, db);
    const { active } = await this.statusOf(db, conv, summary.agent.deleted);
    const pendingRows = await db.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, conv.id), eq(conversationMessages.status, "pending"))).orderBy(asc(conversationMessages.ordinal));
    const linkIds = [conv.continuesFromId, conv.continuedById].filter((x): x is string => x !== null);
    const links = linkIds.length > 0 ? await db.select({ id: conversations.id, title: conversations.title }).from(conversations).where(inArray(conversations.id, linkIds)) : [];
    const handoff = (await db.select().from(conversationHandoffs).where(and(eq(conversationHandoffs.fromConversationId, conv.id), inArray(conversationHandoffs.status, ["generating", "ready", "failed"]))).orderBy(desc(conversationHandoffs.createdAt)).limit(1))[0];
    const block = await this.sendBlock(conv, summary.agent.deleted, pendingRows.length);
    return {
      ...summary,
      seedNote: conv.seedNote,
      continuesFrom: links.find((l) => l.id === conv.continuesFromId) ?? null,
      continuedBy: links.find((l) => l.id === conv.continuedById) ?? null,
      activeTurn: active,
      pending: pendingRows.map((m) => ({ id: m.id, ordinal: m.ordinal, text: m.text, createdAt: m.createdAt.toISOString() })),
      canSend: block === null,
      sendBlockedReason: block,
      lastSeq: conv.lastSeq,
      handoff: handoff ? toHandoff(handoff) : null,
    };
  }

  /** Turns newest first, with the chat-relevant events of each (contracts/rest-api.md). */
  async turns(ownerId: string, id: string, q: TurnsQuery): Promise<TurnsPage> {
    await this.owned(ownerId, id);
    const conds = [eq(executions.conversationId, id)];
    if (q.before !== undefined) conds.push(lt(executions.turnNumber, q.before));
    const rows = await this.db.select().from(executions).where(and(...conds)).orderBy(desc(executions.turnNumber)).limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const ids = page.map((r) => r.id);
    const events = ids.length === 0 ? [] : await this.db.select().from(executionEvents).where(and(inArray(executionEvents.executionId, ids), inArray(executionEvents.type, [...CHAT_EVENT_TYPES]))).orderBy(asc(executionEvents.executionId), asc(executionEvents.seq));
    const tools = ids.length === 0 ? [] : await this.db.select({ executionId: toolInvocations.executionId, n: count() }).from(toolInvocations).where(inArray(toolInvocations.executionId, ids)).groupBy(toolInvocations.executionId);
    const turns: ConversationTurn[] = page.map((r) => ({
      id: r.id,
      number: r.turnNumber ?? 0,
      kind: (r.turnKind ?? "reply") as "reply" | "handoff",
      state: r.state as ExecutionState,
      usedTools: (tools.find((t) => t.executionId === r.id)?.n ?? 0) > 0,
      excludedFromContext: r.excludedFromContext,
      createdAt: r.createdAt.toISOString(),
      endedAt: r.endedAt ? r.endedAt.toISOString() : null,
      usage: r.usage,
      lastSeq: r.lastSeq,
      events: events.filter((e) => e.executionId === r.id).map((e) => ({
        id: e.id, executionId: e.executionId, seq: e.seq, type: e.type, at: e.at.toISOString(), actor: e.actor, payload: e.payload,
        ...(e.stepId ? { stepId: e.stepId } : {}), ...(e.toolInvocationId ? { toolInvocationId: e.toolInvocationId } : {}), ...(e.resourceId ? { resourceId: e.resourceId } : {}),
        ...(e.visualCaptureId ? { visualCaptureId: e.visualCaptureId } : {}), ...(e.approvalRequestId ? { approvalRequestId: e.approvalRequestId } : {}),
      })),
    }));
    const last = page[page.length - 1];
    return { turns, nextBefore: rows.length > q.limit && last?.turnNumber ? last.turnNumber : null };
  }

  async eventsAfter(ownerId: string, id: string, q: ConversationEventsQuery): Promise<WireEvent[]> {
    await this.owned(ownerId, id);
    return this.eventSource.readAfter(id, q.afterSeq, q.limit);
  }
}
