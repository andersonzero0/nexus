import { Inject, Injectable } from "@nestjs/common";
import { MAX_MEMORY_CHARS, type MemoryItem } from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { and, asc, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { notFound } from "../../common/errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agentMemoryItems, agents } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AuditService } from "../audit/audit.service.js";
import { ToolExecutionError } from "../gateway/global-tools/global-tools.js";

/** How many memory notes a claim carries into a run, newest first. */
export const CLAIM_MEMORY_LIMIT = 50;
const SEARCH_LIMIT = 10;

/** Loads the notes for `ClaimBundle.agent.memoryItems` (oldest first among the newest N, so they read chronologically). */
export async function loadMemoryContents(db: DbOrTx, agentId: string, memoryMode: string): Promise<string[]> {
  if (memoryMode !== "persistent") return [];
  const rows = await db.select({ content: agentMemoryItems.content }).from(agentMemoryItems).where(eq(agentMemoryItems.agentId, agentId)).orderBy(desc(agentMemoryItems.createdAt), desc(agentMemoryItems.id)).limit(CLAIM_MEMORY_LIMIT);
  return rows.reverse().map((r) => r.content);
}

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (m) => `\\${m}`);

@Injectable()
export class MemoryService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
  ) {}

  private async assertOwned(ownerId: string, agentId: string): Promise<void> {
    const row = (await this.db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, agentId), eq(agents.ownerId, ownerId), isNull(agents.deletedAt))).limit(1))[0];
    if (!row) throw notFound("Agent");
  }

  async list(ownerId: string, agentId: string): Promise<MemoryItem[]> {
    await this.assertOwned(ownerId, agentId);
    const rows = await this.db.select().from(agentMemoryItems).where(eq(agentMemoryItems.agentId, agentId)).orderBy(asc(agentMemoryItems.createdAt), asc(agentMemoryItems.id));
    return rows.map((r) => ({ id: r.id, content: r.content, sourceExecutionId: r.sourceExecutionId, createdAt: r.createdAt.toISOString() }));
  }

  async remove(ownerId: string, agentId: string, itemId: string): Promise<void> {
    await this.assertOwned(ownerId, agentId);
    const gone = await this.db.delete(agentMemoryItems).where(and(eq(agentMemoryItems.id, itemId), eq(agentMemoryItems.agentId, agentId))).returning({ id: agentMemoryItems.id });
    if (gone.length === 0) throw notFound("Memory item");
    await this.audit.record({ actorKind: "user", actorId: ownerId, action: "agent.memory_item_deleted", targetKind: "agent", targetId: agentId, outcome: "success", details: { itemId } });
  }

  async clear(ownerId: string, agentId: string): Promise<void> {
    await this.assertOwned(ownerId, agentId);
    const gone = await this.db.delete(agentMemoryItems).where(eq(agentMemoryItems.agentId, agentId)).returning({ id: agentMemoryItems.id });
    await this.audit.record({ actorKind: "user", actorId: ownerId, action: "agent.memory_cleared", targetKind: "agent", targetId: agentId, outcome: "success", details: { removed: gone.length } });
  }

  /** `memory.save` / `memory.search`, executed through the gateway like any global tool. */
  async executeTool(key: string, input: Record<string, unknown>, ctx: { agentId: string; executionId: string }): Promise<string> {
    const agent = (await this.db.select({ memoryMode: agents.memoryMode }).from(agents).where(eq(agents.id, ctx.agentId)).limit(1))[0];
    if (agent?.memoryMode !== "persistent") throw new ToolExecutionError("MEMORY_DISABLED", "This agent does not have persistent memory");
    if (key === "memory.save") return this.save(input["content"], ctx);
    if (key === "memory.search") return this.search(input["query"], ctx.agentId);
    throw new ToolExecutionError("TOOL_UNAVAILABLE", `No executor is registered for ${key}`);
  }

  private async save(raw: unknown, ctx: { agentId: string; executionId: string }): Promise<string> {
    const content = typeof raw === "string" ? this.redaction.redact(raw).trim() : "";
    if (content.length === 0 || content.length > MAX_MEMORY_CHARS) throw new ToolExecutionError("INVALID_INPUT", `content must be 1–${String(MAX_MEMORY_CHARS)} characters`);
    await this.db.insert(agentMemoryItems).values({ id: uuidv7(), agentId: ctx.agentId, content, sourceExecutionId: ctx.executionId });
    return "Saved to memory.";
  }

  private async search(raw: unknown, agentId: string): Promise<string> {
    const terms = (typeof raw === "string" ? raw : "").split(/\s+/).map((t) => t.trim()).filter((t) => t.length > 0).slice(0, 8);
    const match = terms.length > 0 ? or(...terms.map((t) => ilike(agentMemoryItems.content, `%${escapeLike(t)}%`))) : sql`true`;
    const rows = await this.db.select({ content: agentMemoryItems.content }).from(agentMemoryItems).where(and(eq(agentMemoryItems.agentId, agentId), match)).orderBy(desc(agentMemoryItems.createdAt)).limit(SEARCH_LIMIT);
    return rows.length === 0 ? "No matching memory." : rows.map((r, i) => `${String(i + 1)}. ${r.content}`).join("\n");
  }
}
