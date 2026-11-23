import { Inject, Injectable } from "@nestjs/common";
import {
  MAX_MEMORY_CHARS, MEMORY_REF, type MemoryApprove, type MemoryCreate, type MemoryItem, type MemoryListQuery, type MemoryPatch, type MemorySummary, type MemoryTeach, type MemoryType,
} from "@nexus/contracts";
import {
  FACT_UNCONFIRMED_DAYS, MEMORY_CEILING_DEFAULT, MEMORY_UNUSED_DAYS, ACTIVE, afterAgentWrite, afterOwnerWrite, contentNormSha256, rank, sharesVerbatimPassage, uuidv7,
  type ItemState, type RankCandidate,
} from "@nexus/domain";
import { and, asc, count, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agentMemoryItems, agentPromptSettings, agents, conversations, auditRecords, executions, toolInvocations } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AuditService } from "../audit/audit.service.js";
import { ToolExecutionError } from "../gateway/global-tools/global-tools.js";

const SEARCH_LIMIT = 10;
const DAY_MS = 86_400_000;
/** Tools whose output is not untrusted data (the platform's own): they never feed the verbatim check. */
const TRUSTED_TOOLS = /^(clock|calculator|memory|tools|resources)\./;

type Row = typeof agentMemoryItems.$inferSelect;

const refOf = (row: Pick<Row, "refNo">): string => `m${String(row.refNo)}`;
const PENDING_TEXT = { lesson_review: "lessons wait for the owner's approval", verbatim_output: "it repeats text from a tool's output" } as const;

/** Notes of an agent, as candidates for the prompt's memory layer (active only, FR-036). */
export interface MemoryCandidate extends RankCandidate {
  readonly itemId: string;
}

/**
 * Agent memory (spec 004 FR-030–FR-045): typed notes with stable refs, an agent side (the `memory.*` tools) and an owner side (REST).
 * Everything stored is redacted first, then normalized and hashed so a duplicate is refused. Notes are data: a pending note is never
 * injected or searchable, and text copied from untrusted tool output is quarantined whatever the settings.
 */
@Injectable()
export class MemoryService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
  ) {}

  // ---- shared -------------------------------------------------------------------------------------------------

  private async assertOwned(ownerId: string, agentId: string, db: DbOrTx = this.db): Promise<{ id: string; memoryMode: string }> {
    const row = (await db.select({ id: agents.id, memoryMode: agents.memoryMode }).from(agents).where(and(eq(agents.id, agentId), eq(agents.ownerId, ownerId), isNull(agents.deletedAt))).limit(1))[0];
    if (!row) throw notFound("Agent");
    return row;
  }

  private async settings(agentId: string, db: DbOrTx): Promise<{ ceiling: number; lessonReview: boolean }> {
    const s = (await db.select({ c: agentPromptSettings.memoryCeiling, r: agentPromptSettings.lessonReview }).from(agentPromptSettings).where(eq(agentPromptSettings.agentId, agentId)).limit(1))[0];
    return { ceiling: s?.c ?? MEMORY_CEILING_DEFAULT, lessonReview: s?.r ?? false };
  }

  private toItem(r: Row, convId: string | null, now: number = Date.now()): MemoryItem {
    const lastUsed = r.lastUsedAt?.getTime() ?? null;
    return {
      id: r.id,
      ref: refOf(r),
      content: r.content,
      type: r.type as MemoryType,
      status: r.status as MemoryItem["status"],
      pendingReason: r.pendingReason as MemoryItem["pendingReason"],
      origin: { kind: r.originKind as MemoryItem["origin"]["kind"], executionId: r.sourceExecutionId, conversationId: convId ?? r.originConversationId },
      sourceExecutionId: r.sourceExecutionId,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      lastChangedBy: r.lastChangedBy as "agent" | "owner",
      useCount: r.useCount,
      lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
      lastConfirmedAt: r.lastConfirmedAt.toISOString(),
      stale: {
        unused: (lastUsed ?? r.createdAt.getTime()) <= now - MEMORY_UNUSED_DAYS * DAY_MS,
        unconfirmed: r.type === "fact" && r.lastConfirmedAt.getTime() <= now - FACT_UNCONFIRMED_DAYS * DAY_MS,
      },
    };
  }

  private async audited(db: DbOrTx, actor: "agent" | "owner", ownerId: string | null, action: string, agentId: string, r: Pick<Row, "id" | "refNo" | "type" | "status">, executionId?: string, extra: Record<string, unknown> = {}): Promise<void> {
    // never the text: only who, which note and its state
    await this.audit.record({ actorKind: actor === "owner" ? "user" : "agent", actorId: actor === "owner" ? ownerId : null, action, targetKind: "agent", targetId: agentId, ...(executionId ? { executionId } : {}), outcome: "success", details: { itemId: r.id, ref: refOf(r), type: r.type, status: r.status, actor, ...extra } }, db);
  }

  /** The owner changed memory: the frame of every open conversation notices (`agents.memory_owner_rev`). */
  private async bumpOwnerRev(db: DbOrTx, agentId: string): Promise<void> {
    await db.update(agents).set({ memoryOwnerRev: sql`${agents.memoryOwnerRev} + 1` }).where(eq(agents.id, agentId));
  }

  private async nextRef(db: DbOrTx, agentId: string): Promise<number> {
    const r = (await db.update(agents).set({ memoryRefSeq: sql`${agents.memoryRefSeq} + 1` }).where(eq(agents.id, agentId)).returning({ n: agents.memoryRefSeq }))[0];
    if (!r) throw notFound("Agent");
    return r.n;
  }

  private clean(raw: unknown): string {
    const content = typeof raw === "string" ? this.redaction.redact(raw).trim() : "";
    if (content.length === 0 || content.length > MAX_MEMORY_CHARS) throw new ToolExecutionError("INVALID_INPUT", `content must be 1–${String(MAX_MEMORY_CHARS)} characters`);
    return content;
  }

  // ---- prompt side --------------------------------------------------------------------------------------------

  /** Active notes of a persistent agent, as candidates for the memory layer (never a pending one, FR-036). */
  async activeCandidates(agentId: string, db: DbOrTx = this.db): Promise<MemoryCandidate[]> {
    const rows = await db.select().from(agentMemoryItems).where(and(eq(agentMemoryItems.agentId, agentId), eq(agentMemoryItems.status, "active"))).orderBy(asc(agentMemoryItems.refNo));
    return rows.map((r) => ({ id: r.id, itemId: r.id, ref: r.refNo, type: r.type as MemoryType, text: r.content, lastConfirmedAt: r.lastConfirmedAt.getTime() }));
  }

  /** +1 once per run or turn for every note that was put into the prompt (the item is "used"). */
  async recordInjection(db: DbOrTx, itemIds: readonly string[]): Promise<void> {
    if (itemIds.length === 0) return;
    await db.update(agentMemoryItems).set({ useCount: sql`${agentMemoryItems.useCount} + 1`, lastUsedAt: new Date() }).where(inArray(agentMemoryItems.id, [...itemIds]));
  }

  /** Ids of the given items that are still active (a frame re-selects when one is not, FR-040). */
  async activeIds(db: DbOrTx, itemIds: readonly string[]): Promise<Set<string>> {
    if (itemIds.length === 0) return new Set();
    const rows = await db.select({ id: agentMemoryItems.id }).from(agentMemoryItems).where(and(inArray(agentMemoryItems.id, [...itemIds]), eq(agentMemoryItems.status, "active")));
    return new Set(rows.map((r) => r.id));
  }

  // ---- owner side (REST) --------------------------------------------------------------------------------------

  async list(ownerId: string, agentId: string, q: MemoryListQuery = {}): Promise<MemoryItem[]> {
    await this.assertOwned(ownerId, agentId);
    const rows = await this.db.select().from(agentMemoryItems).where(and(eq(agentMemoryItems.agentId, agentId), q.status ? eq(agentMemoryItems.status, q.status) : undefined, q.type ? eq(agentMemoryItems.type, q.type) : undefined)).orderBy(asc(agentMemoryItems.createdAt), asc(agentMemoryItems.id));
    const now = Date.now();
    const items = rows.map((r) => this.toItem(r, null, now));
    return q.stale === "unused" ? items.filter((i) => i.stale.unused) : q.stale === "unconfirmed" ? items.filter((i) => i.stale.unconfirmed) : items;
  }

  async summary(ownerId: string, agentId: string): Promise<MemorySummary> {
    const agent = await this.assertOwned(ownerId, agentId);
    const s = await this.settings(agentId, this.db);
    const [total] = await this.db.select({ n: count() }).from(agentMemoryItems).where(eq(agentMemoryItems.agentId, agentId));
    const [pending] = await this.db.select({ n: count() }).from(agentMemoryItems).where(and(eq(agentMemoryItems.agentId, agentId), eq(agentMemoryItems.status, "pending")));
    const reached = (await this.db.select({ at: auditRecords.at }).from(auditRecords).where(and(eq(auditRecords.action, "memory.ceiling_reached"), eq(auditRecords.targetId, agentId))).orderBy(sql`${auditRecords.at} DESC`).limit(1))[0];
    return { count: total?.n ?? 0, ceiling: s.ceiling, pending: pending?.n ?? 0, ceilingReachedAt: reached?.at.toISOString() ?? null, memoryMode: agent.memoryMode as "none" | "persistent" };
  }

  private async assertRoom(db: DbOrTx, agentId: string, ceiling: number): Promise<void> {
    const [c] = await db.select({ n: count() }).from(agentMemoryItems).where(eq(agentMemoryItems.agentId, agentId));
    if ((c?.n ?? 0) >= ceiling) throw new NexusError("MEMORY_CEILING_REACHED", "This agent's memory is full. Delete some notes first.", { context: { count: c?.n ?? 0, ceiling } });
  }

  private async duplicateOf(db: DbOrTx, agentId: string, content: string, exceptId?: string): Promise<Row | undefined> {
    const rows = await db.select().from(agentMemoryItems).where(and(eq(agentMemoryItems.agentId, agentId), eq(agentMemoryItems.contentNormSha256, contentNormSha256(content))));
    return rows.find((r) => r.id !== exceptId);
  }

  private duplicateError(row: Row): NexusError {
    return new NexusError("MEMORY_DUPLICATE", `This is already saved as ${refOf(row)}.`, { context: { ref: refOf(row) } });
  }

  private async insertItem(db: DbOrTx, agentId: string, content: string, type: MemoryType, state: ItemState, by: "agent" | "owner", origin: { kind: "execution" | "conversation" | "owner"; executionId: string | null; conversationId: string | null }): Promise<Row> {
    const refNo = await this.nextRef(db, agentId);
    const now = new Date();
    const [row] = await db.insert(agentMemoryItems).values({
      id: uuidv7(), agentId, content, type, status: state.status, pendingReason: state.pendingReason, refNo, originKind: origin.kind, originConversationId: origin.conversationId, sourceExecutionId: origin.executionId,
      lastChangedBy: by, lastConfirmedAt: now, updatedAt: now, createdAt: now, contentNormSha256: contentNormSha256(content),
    }).returning();
    if (!row) throw new Error("memory insert returned no row");
    return row;
  }

  /** Owner add (FR-042): active at once. Refused at the ceiling, as a duplicate and for an agent without persistent memory. */
  async create(ownerId: string, agentId: string, body: MemoryCreate): Promise<MemoryItem> {
    return this.db.transaction(async (tx) => {
      const agent = await this.assertOwned(ownerId, agentId, tx);
      if (agent.memoryMode !== "persistent") throw new NexusError("MEMORY_DISABLED", "This agent does not have persistent memory. Turn it on to add notes.");
      await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).for("update");
      const content = this.redaction.redact(body.content).trim();
      const s = await this.settings(agentId, tx);
      await this.assertRoom(tx, agentId, s.ceiling);
      const dup = await this.duplicateOf(tx, agentId, content);
      if (dup) throw this.duplicateError(dup);
      const row = await this.insertItem(tx, agentId, content, body.type, afterOwnerWrite(), "owner", { kind: "owner", executionId: null, conversationId: null });
      await this.bumpOwnerRev(tx, agentId);
      await this.audited(tx, "owner", ownerId, "memory.item_created", agentId, row);
      return this.toItem(row, null);
    });
  }

  /** Owner edit: active at once, `last_confirmed_at = now`, never `pending` (FR-042). */
  async patch(ownerId: string, agentId: string, itemId: string, body: MemoryPatch): Promise<MemoryItem> {
    return this.db.transaction(async (tx) => {
      await this.assertOwned(ownerId, agentId, tx);
      const row = (await tx.select().from(agentMemoryItems).where(and(eq(agentMemoryItems.id, itemId), eq(agentMemoryItems.agentId, agentId))).for("update").limit(1))[0];
      if (!row) throw notFound("Memory item");
      const content = body.content !== undefined ? this.redaction.redact(body.content).trim() : row.content;
      if (body.content !== undefined) {
        const dup = await this.duplicateOf(tx, agentId, content, itemId);
        if (dup) throw this.duplicateError(dup);
      }
      const [updated] = await tx.update(agentMemoryItems).set({ content, type: body.type ?? row.type, contentNormSha256: contentNormSha256(content), status: "active", pendingReason: null, lastChangedBy: "owner", lastConfirmedAt: new Date(), updatedAt: new Date() }).where(eq(agentMemoryItems.id, itemId)).returning();
      if (!updated) throw notFound("Memory item");
      await this.bumpOwnerRev(tx, agentId);
      await this.audited(tx, "owner", ownerId, "memory.item_updated", agentId, updated);
      return this.toItem(updated, null);
    });
  }

  async remove(ownerId: string, agentId: string, itemId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertOwned(ownerId, agentId, tx);
      const gone = (await tx.delete(agentMemoryItems).where(and(eq(agentMemoryItems.id, itemId), eq(agentMemoryItems.agentId, agentId))).returning())[0];
      if (!gone) throw notFound("Memory item");
      await this.bumpOwnerRev(tx, agentId);
      await this.audited(tx, "owner", ownerId, "memory.item_removed", agentId, gone);
    });
  }

  async clear(ownerId: string, agentId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertOwned(ownerId, agentId, tx);
      const gone = await tx.delete(agentMemoryItems).where(eq(agentMemoryItems.agentId, agentId)).returning({ id: agentMemoryItems.id });
      await this.bumpOwnerRev(tx, agentId);
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "agent.memory_cleared", targetKind: "agent", targetId: agentId, outcome: "success", details: { removed: gone.length } }, tx);
    });
  }

  async bulkDelete(ownerId: string, agentId: string, ids: readonly string[]): Promise<{ removed: number }> {
    return this.db.transaction(async (tx) => {
      await this.assertOwned(ownerId, agentId, tx);
      const gone = await tx.delete(agentMemoryItems).where(and(eq(agentMemoryItems.agentId, agentId), inArray(agentMemoryItems.id, [...ids]))).returning({ id: agentMemoryItems.id });
      await this.bumpOwnerRev(tx, agentId);
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "memory.bulk_deleted", targetKind: "agent", targetId: agentId, outcome: "success", details: { removed: gone.length, actor: "owner" } }, tx);
      return { removed: gone.length };
    });
  }

  /** Approve a pending note as it is, or edit it first (edit-and-approve). */
  async approve(ownerId: string, agentId: string, itemId: string, body: MemoryApprove): Promise<MemoryItem> {
    return this.db.transaction(async (tx) => {
      await this.assertOwned(ownerId, agentId, tx);
      const row = (await tx.select().from(agentMemoryItems).where(and(eq(agentMemoryItems.id, itemId), eq(agentMemoryItems.agentId, agentId))).for("update").limit(1))[0];
      if (!row) throw notFound("Memory item");
      if (row.status !== "pending") throw new NexusError("INVALID_TRANSITION", "Only a note waiting for review can be approved");
      const content = body.content !== undefined ? this.redaction.redact(body.content).trim() : row.content;
      if (body.content !== undefined) {
        const dup = await this.duplicateOf(tx, agentId, content, itemId);
        if (dup) throw this.duplicateError(dup);
      }
      const [updated] = await tx.update(agentMemoryItems).set({ content, type: body.type ?? row.type, contentNormSha256: contentNormSha256(content), status: ACTIVE.status, pendingReason: ACTIVE.pendingReason, lastChangedBy: "owner", lastConfirmedAt: new Date(), updatedAt: new Date() }).where(eq(agentMemoryItems.id, itemId)).returning();
      if (!updated) throw notFound("Memory item");
      await this.bumpOwnerRev(tx, agentId);
      await this.audited(tx, "owner", ownerId, "memory.item_approved", agentId, updated, undefined, { edited: body.content !== undefined || body.type !== undefined });
      return this.toItem(updated, null);
    });
  }

  async reject(ownerId: string, agentId: string, itemId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertOwned(ownerId, agentId, tx);
      const row = (await tx.select().from(agentMemoryItems).where(and(eq(agentMemoryItems.id, itemId), eq(agentMemoryItems.agentId, agentId))).for("update").limit(1))[0];
      if (!row) throw notFound("Memory item");
      if (row.status !== "pending") throw new NexusError("INVALID_TRANSITION", "Only a note waiting for review can be rejected; delete it instead");
      await tx.delete(agentMemoryItems).where(eq(agentMemoryItems.id, itemId));
      await this.bumpOwnerRev(tx, agentId);
      await this.audited(tx, "owner", ownerId, "memory.item_rejected", agentId, row);
    });
  }

  /** "Teach this" (FR-042): a note the owner writes after reading a reply. Origin `owner`, linked to the run or conversation, active. */
  async teach(ownerId: string, agentId: string, body: MemoryTeach): Promise<MemoryItem> {
    return this.db.transaction(async (tx) => {
      const agent = await this.assertOwned(ownerId, agentId, tx);
      if (agent.memoryMode !== "persistent") throw new NexusError("MEMORY_DISABLED", "This agent does not have persistent memory. Turn it on to teach it.");
      await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).for("update");
      let executionId: string | null = null;
      let conversationId: string | null = null;
      if (body.executionId) {
        const e = (await tx.select({ id: executions.id, c: executions.conversationId }).from(executions).where(and(eq(executions.id, body.executionId), eq(executions.ownerId, ownerId), eq(executions.agentId, agentId))).limit(1))[0];
        if (!e) throw notFound("Execution");
        executionId = e.id;
        conversationId = e.c;
      }
      if (body.conversationId) {
        const c = (await tx.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.id, body.conversationId), eq(conversations.ownerId, ownerId), eq(conversations.agentId, agentId))).limit(1))[0];
        if (!c) throw notFound("Conversation");
        conversationId = c.id;
      }
      const content = this.redaction.redact(body.content).trim();
      const s = await this.settings(agentId, tx);
      await this.assertRoom(tx, agentId, s.ceiling);
      const dup = await this.duplicateOf(tx, agentId, content);
      if (dup) throw this.duplicateError(dup);
      const row = await this.insertItem(tx, agentId, content, body.type, afterOwnerWrite(), "owner", { kind: "owner", executionId, conversationId });
      await this.bumpOwnerRev(tx, agentId);
      await this.audited(tx, "owner", ownerId, "memory.item_created", agentId, row, undefined, { taught: true });
      return this.toItem(row, null);
    });
  }

  // ---- agent side (the memory.* tools) ------------------------------------------------------------------------

  /** `memory.save` / `memory.update` / `memory.remove` / `memory.search`, executed through the gateway like any global tool. */
  async executeTool(key: string, input: Record<string, unknown>, ctx: { agentId: string; executionId: string }): Promise<string> {
    const agent = (await this.db.select({ memoryMode: agents.memoryMode }).from(agents).where(eq(agents.id, ctx.agentId)).limit(1))[0];
    if (agent?.memoryMode !== "persistent") throw new ToolExecutionError("MEMORY_DISABLED", "This agent does not have persistent memory");
    switch (key) {
      case "memory.save": return this.save(input, ctx);
      case "memory.update": return this.update(input, ctx);
      case "memory.remove": return this.removeByRef(input, ctx);
      case "memory.search": return this.search(input["query"], ctx.agentId);
      default: throw new ToolExecutionError("TOOL_UNAVAILABLE", `No executor is registered for ${key}`);
    }
  }

  private typeOf(raw: unknown): MemoryType {
    if (raw !== "preference" && raw !== "lesson" && raw !== "fact") throw new ToolExecutionError("INVALID_INPUT", 'type must be "preference", "lesson" or "fact"');
    return raw;
  }

  /** The model-visible outputs of UNTRUSTED tools of this run and, for a turn, of the earlier turns of its conversation. */
  private async untrustedCorpus(db: DbOrTx, executionId: string): Promise<string> {
    const exec = (await db.select({ c: executions.conversationId, n: executions.turnNumber }).from(executions).where(eq(executions.id, executionId)).limit(1))[0];
    const ids = exec?.c ? (await db.select({ id: executions.id }).from(executions).where(and(eq(executions.conversationId, exec.c), lte(executions.turnNumber, exec.n ?? 0)))).map((r) => r.id) : [executionId];
    if (ids.length === 0) return "";
    const rows = await db.select({ key: toolInvocations.toolKey, summary: toolInvocations.resultSummary }).from(toolInvocations).where(and(inArray(toolInvocations.executionId, ids), eq(toolInvocations.status, "succeeded")));
    return rows
      .filter((r) => !TRUSTED_TOOLS.test(r.key))
      .flatMap((r) => (Array.isArray(r.summary) ? (r.summary as Array<{ type?: string; text?: string }>).flatMap((b) => (b.type === "text" && typeof b.text === "string" ? [b.text] : [])) : []))
      .join("\n");
  }

  private async originOf(db: DbOrTx, executionId: string): Promise<{ kind: "execution" | "conversation"; executionId: string; conversationId: string | null }> {
    const e = (await db.select({ c: executions.conversationId }).from(executions).where(eq(executions.id, executionId)).limit(1))[0];
    return { kind: e?.c ? "conversation" : "execution", executionId, conversationId: e?.c ?? null };
  }

  private async noteCeiling(db: DbOrTx, agentId: string, executionId: string, count_: number): Promise<void> {
    // one record per run: the owner learns that memory is full without a flood of audit rows
    const seen = (await db.select({ id: auditRecords.id }).from(auditRecords).where(and(eq(auditRecords.executionId, executionId), eq(auditRecords.action, "memory.ceiling_reached"))).limit(1))[0];
    if (!seen) await this.audit.record({ actorKind: "agent", actorId: null, action: "memory.ceiling_reached", targetKind: "agent", targetId: agentId, executionId, outcome: "denied", details: { count: count_, actor: "agent" } }, db);
  }

  private pendingNote(row: Row): string {
    return `Saved as ${refOf(row)}; it waits for the owner's review (${PENDING_TEXT[row.pendingReason as keyof typeof PENDING_TEXT]}).`;
  }

  private async save(input: Record<string, unknown>, ctx: { agentId: string; executionId: string }): Promise<string> {
    const content = this.clean(input["content"]);
    const type = this.typeOf(input["type"]);
    try {
      return await this.saveLocked(content, type, ctx);
    } catch (e) {
      // the refusal rolled the save back, so the owner's notice (one per run) is recorded outside of it
      if (e instanceof ToolExecutionError && e.code === "MEMORY_CEILING_REACHED") {
        const [c] = await this.db.select({ n: count() }).from(agentMemoryItems).where(eq(agentMemoryItems.agentId, ctx.agentId));
        await this.noteCeiling(this.db, ctx.agentId, ctx.executionId, c?.n ?? 0);
      }
      throw e;
    }
  }

  private async saveLocked(content: string, type: MemoryType, ctx: { agentId: string; executionId: string }): Promise<string> {
    return this.db.transaction(async (tx) => {
      await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, ctx.agentId)).for("update");
      const s = await this.settings(ctx.agentId, tx);
      const dup = await this.duplicateOf(tx, ctx.agentId, content);
      if (dup) throw new ToolExecutionError("MEMORY_DUPLICATE", `This is already saved as ${refOf(dup)}. Use memory.update to change it.`);
      const [c] = await tx.select({ n: count() }).from(agentMemoryItems).where(eq(agentMemoryItems.agentId, ctx.agentId));
      if ((c?.n ?? 0) >= s.ceiling) {
        throw new ToolExecutionError("MEMORY_CEILING_REACHED", `Memory is full (${String(c?.n ?? 0)} notes). Update or remove a note before saving a new one.`);
      }
      const verbatim = sharesVerbatimPassage(content, await this.untrustedCorpus(tx, ctx.executionId));
      const state = afterAgentWrite({ type, verbatim, lessonReview: s.lessonReview });
      const row = await this.insertItem(tx, ctx.agentId, content, type, state, "agent", await this.originOf(tx, ctx.executionId));
      await this.audited(tx, "agent", null, "memory.item_created", ctx.agentId, row, ctx.executionId);
      return row.status === "pending" ? this.pendingNote(row) : `Saved as ${refOf(row)} (${row.type}).`;
    });
  }

  private async byRef(db: DbOrTx, agentId: string, rawRef: unknown): Promise<Row> {
    const ref = typeof rawRef === "string" ? rawRef.trim() : "";
    const row = MEMORY_REF.test(ref) ? (await db.select().from(agentMemoryItems).where(and(eq(agentMemoryItems.agentId, agentId), eq(agentMemoryItems.refNo, Number(ref.slice(1))))).for("update").limit(1))[0] : undefined;
    if (!row) throw new ToolExecutionError("MEMORY_ITEM_UNKNOWN", `No memory note "${ref.slice(0, 40)}" of yours.`);
    return row;
  }

  private async update(input: Record<string, unknown>, ctx: { agentId: string; executionId: string }): Promise<string> {
    if (input["content"] === undefined && input["type"] === undefined) throw new ToolExecutionError("INVALID_INPUT", "give a new content, a new type or both");
    return this.db.transaction(async (tx) => {
      await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, ctx.agentId)).for("update");
      const row = await this.byRef(tx, ctx.agentId, input["ref"]);
      const content = input["content"] !== undefined ? this.clean(input["content"]) : row.content;
      const type = input["type"] !== undefined ? this.typeOf(input["type"]) : (row.type as MemoryType);
      const dup = input["content"] !== undefined ? await this.duplicateOf(tx, ctx.agentId, content, row.id) : undefined;
      if (dup) throw new ToolExecutionError("MEMORY_DUPLICATE", `This is already saved as ${refOf(dup)}. Use memory.update to change it.`);
      const s = await this.settings(ctx.agentId, tx);
      const verbatim = sharesVerbatimPassage(content, await this.untrustedCorpus(tx, ctx.executionId));
      let state = afterAgentWrite({ type, previousType: row.type as MemoryType, verbatim, lessonReview: s.lessonReview });
      // an agent cannot un-quarantine a note by rewriting it: a pending note stays pending until the owner decides
      if (row.status === "pending" && state.status === "active") state = { status: "pending", pendingReason: row.pendingReason as ItemState["pendingReason"] };
      const [updated] = await tx.update(agentMemoryItems).set({ content, type, contentNormSha256: contentNormSha256(content), status: state.status, pendingReason: state.pendingReason, lastChangedBy: "agent", lastConfirmedAt: new Date(), updatedAt: new Date() }).where(eq(agentMemoryItems.id, row.id)).returning();
      if (!updated) throw new ToolExecutionError("MEMORY_ITEM_UNKNOWN", `No memory note "m${String(row.refNo)}" of yours.`);
      await this.audited(tx, "agent", null, "memory.item_updated", ctx.agentId, updated, ctx.executionId);
      return updated.status === "pending" ? `Updated ${refOf(updated)}; it waits for the owner's review (${PENDING_TEXT[updated.pendingReason as keyof typeof PENDING_TEXT]}).` : `Updated ${refOf(updated)}.`;
    });
  }

  private async removeByRef(input: Record<string, unknown>, ctx: { agentId: string; executionId: string }): Promise<string> {
    return this.db.transaction(async (tx) => {
      const row = await this.byRef(tx, ctx.agentId, input["ref"]);
      await tx.delete(agentMemoryItems).where(eq(agentMemoryItems.id, row.id));
      await this.audited(tx, "agent", null, "memory.item_removed", ctx.agentId, row, ctx.executionId);
      return `Removed ${refOf(row)}.`;
    });
  }

  /** Active notes only; lines `[m<ref> <type>] <text>`. Every hit counts as a use. */
  private async search(raw: unknown, agentId: string): Promise<string> {
    const query = typeof raw === "string" ? raw : "";
    const candidates = await this.activeCandidates(agentId);
    const hits = rank(query, candidates).filter((r) => r.score > 0).slice(0, SEARCH_LIMIT);
    if (hits.length === 0) return "No matching memory.";
    await this.recordInjection(this.db, hits.map((h) => h.item.id));
    return hits.map((h) => `[m${String(h.item.ref)} ${h.item.type}] ${h.item.text.replace(/\s*[\r\n]+\s*/g, " / ")}`).join("\n");
  }
}
