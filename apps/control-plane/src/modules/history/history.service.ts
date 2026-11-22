import { Inject, Injectable } from "@nestjs/common";
import { MAX_HISTORY_REPLIES, type ExecutionState, type HistoryItem, type HistoryPage, type HistoryQuery } from "@nexus/contracts";
import { and, desc, eq, exists, gte, inArray, isNotNull, isNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import { NexusError } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agents, conversations, executions, toolInvocations } from "../../infra/db/schema/index.js";
import { toSummary } from "../executions/execution-mapper.js";

const encode = (t: Date, id: string): string => Buffer.from(JSON.stringify({ t: t.toISOString(), id })).toString("base64url");
function decode(cursor: string): { t: Date; id: string } {
  try {
    const o = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { t?: string; id?: string };
    if (typeof o.t !== "string" || typeof o.id !== "string" || Number.isNaN(Date.parse(o.t))) throw new Error("bad");
    return { t: new Date(o.t), id: o.id };
  } catch {
    throw new NexusError("VALIDATION_FAILED", "Invalid cursor", { issues: [{ path: ["cursor"], message: "invalid" }] });
  }
}

/**
 * `GET /history` (spec 003, R11): tasks and tool-using conversations in ONE newest-first, cursor-paginated list, grouped on the server
 * so a page never splits a conversation. Plain chat never appears (SC-007); a conversation appears once a reply of it used a tool, and
 * is dated by its last tool-using reply. Tasks keep exactly their `ExecutionSummary`.
 */
@Injectable()
export class HistoryService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(ownerId: string, q: HistoryQuery): Promise<HistoryPage> {
    const cursor = q.cursor ? decode(q.cursor) : undefined;
    const before = (col: Parameters<typeof lt>[0], idCol: Parameters<typeof lt>[0]): SQL | undefined =>
      cursor ? or(lt(col, cursor.t), and(eq(col, cursor.t), lt(idCol, cursor.id))) : undefined;

    const taskConds: Array<SQL | undefined> = [eq(executions.ownerId, ownerId), isNull(executions.conversationId), before(executions.createdAt, executions.id)];
    if (q.agentId) taskConds.push(eq(executions.agentId, q.agentId));
    if (q.state) taskConds.push(eq(executions.state, q.state));
    if (q.from) taskConds.push(gte(executions.createdAt, new Date(q.from)));
    if (q.to) taskConds.push(lte(executions.createdAt, new Date(q.to)));
    const taskRows = await this.db.select().from(executions).where(and(...taskConds)).orderBy(desc(executions.createdAt), desc(executions.id)).limit(q.limit + 1);

    const convConds: Array<SQL | undefined> = [eq(conversations.ownerId, ownerId), isNotNull(conversations.lastToolTurnAt), sql`${conversations.toolTurns} > 0`, before(conversations.lastToolTurnAt, conversations.id)];
    if (q.agentId) convConds.push(eq(conversations.agentId, q.agentId));
    if (q.from) convConds.push(gte(conversations.lastToolTurnAt, new Date(q.from)));
    if (q.to) convConds.push(lte(conversations.lastToolTurnAt, new Date(q.to)));
    const convRows = q.state
      ? [] // a state describes a task; a conversation has none
      : await this.db
          .select({ c: conversations, agentName: agents.name })
          .from(conversations)
          .innerJoin(agents, eq(agents.id, conversations.agentId))
          .where(and(...convConds))
          .orderBy(desc(conversations.lastToolTurnAt), desc(conversations.id))
          .limit(q.limit + 1);

    const replies = convRows.length === 0 ? [] : await this.db
      .select()
      .from(executions)
      .where(and(
        inArray(executions.conversationId, convRows.map((r) => r.c.id)),
        eq(executions.turnKind, "reply"),
        exists(this.db.select({ one: sql`1` }).from(toolInvocations).where(eq(toolInvocations.executionId, executions.id))),
      ))
      .orderBy(desc(executions.turnNumber));

    const items: Array<{ key: Date; id: string; item: HistoryItem }> = [
      ...taskRows.map((r) => ({ key: r.createdAt, id: r.id, item: { kind: "execution" as const, sortAt: r.createdAt.toISOString(), execution: toSummary(r) } })),
      ...convRows.flatMap(({ c, agentName }) => {
        if (!c.lastToolTurnAt) return [];
        const mine = replies.filter((r) => r.conversationId === c.id).slice(0, MAX_HISTORY_REPLIES);
        const item: HistoryItem = {
          kind: "conversation",
          sortAt: c.lastToolTurnAt.toISOString(),
          conversation: {
            id: c.id, title: c.title, agent: { id: c.agentId, name: agentName }, toolTurns: c.toolTurns, lastToolTurnAt: c.lastToolTurnAt.toISOString(), costUsd: Number(c.costUsd), costPartial: c.costPartial,
            replies: mine.map((r) => ({ id: r.id, number: r.turnNumber ?? 0, state: r.state as ExecutionState, createdAt: r.createdAt.toISOString(), endedAt: r.endedAt ? r.endedAt.toISOString() : null, task: r.task })),
          },
        };
        return [{ key: c.lastToolTurnAt, id: c.id, item }];
      }),
    ].sort((a, b) => b.key.getTime() - a.key.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

    const page = items.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: page.map((p) => p.item), nextCursor: items.length > q.limit && last ? encode(last.key, last.id) : null };
  }
}
