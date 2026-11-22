import { Inject, Injectable } from "@nestjs/common";
import type { ApprovalListQuery, ApprovalRequest, ApprovalTopicEvent, ResourceType } from "@nexus/contracts";
import { and, asc, desc, eq, inArray, type SQL } from "drizzle-orm";
import { notFound } from "../../common/errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agents, approvalRequests, conversations, executions, resources } from "../../infra/db/schema/index.js";
import { RealtimeService } from "../realtime/realtime.service.js";

export type ApprovalRow = typeof approvalRequests.$inferSelect;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** Reads approval requests as their public DTO and announces changes on the `approvals` topic (T193). */
@Injectable()
export class ApprovalViewService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  private async hydrate(db: DbOrTx, rows: readonly ApprovalRow[]): Promise<ApprovalRequest[]> {
    if (rows.length === 0) return [];
    const agentIds = [...new Set(rows.map((r) => r.agentId))];
    const resourceIds = [...new Set(rows.flatMap((r) => (r.resourceId ? [r.resourceId] : [])))];
    const agentRows = await db.select({ id: agents.id, name: agents.name }).from(agents).where(inArray(agents.id, agentIds));
    const resourceRows = resourceIds.length > 0 ? await db.select({ id: resources.id, name: resources.name, type: resources.type }).from(resources).where(inArray(resources.id, resourceIds)) : [];
    const agentName = new Map(agentRows.map((a) => [a.id, a.name]));
    // Spec 003: a request raised during a conversation turn links back to its chat (tasks: null)
    const executionIds = [...new Set(rows.map((r) => r.executionId))];
    const chatRows = await db
      .select({ executionId: executions.id, conversationId: conversations.id, title: conversations.title })
      .from(executions)
      .innerJoin(conversations, eq(conversations.id, executions.conversationId))
      .where(inArray(executions.id, executionIds));
    const chatOf = new Map(chatRows.map((c) => [c.executionId, { id: c.conversationId, title: c.title }]));
    const resourceById = new Map(resourceRows.map((r) => [r.id, r]));
    return rows.map((r) => {
      const res = r.resourceId ? resourceById.get(r.resourceId) : undefined;
      return {
        id: r.id,
        executionId: r.executionId,
        agent: { id: r.agentId, name: agentName.get(r.agentId) ?? "agent" },
        resource: res ? { id: res.id, name: res.name, type: res.type as ResourceType } : null,
        operation: r.operation,
        capabilityKey: r.capabilityKey,
        paramsMasked: r.paramsMasked,
        requestedAt: r.requestedAt.toISOString(),
        expiresAt: iso(r.expiresAt),
        status: r.status as ApprovalRequest["status"],
        decidedAt: iso(r.decidedAt),
        decisionNote: r.decisionNote,
        outcome: (r.outcome ?? null) as ApprovalRequest["outcome"],
        conversation: chatOf.get(r.executionId) ?? null,
      };
    });
  }

  async toDto(row: ApprovalRow, db: DbOrTx = this.db): Promise<ApprovalRequest> {
    const [dto] = await this.hydrate(db, [row]);
    if (!dto) throw new Error("approval hydrate invariant");
    return dto;
  }

  async list(ownerId: string, q: ApprovalListQuery): Promise<ApprovalRequest[]> {
    const conds: Array<SQL | undefined> = [eq(approvalRequests.ownerId, ownerId)];
    if (q.status) conds.push(eq(approvalRequests.status, q.status));
    if (q.executionId) conds.push(eq(approvalRequests.executionId, q.executionId));
    // pending ones oldest first (the next to expire); history newest first
    const rows = await this.db
      .select()
      .from(approvalRequests)
      .where(and(...conds))
      .orderBy(...(q.status === "pending" ? [asc(approvalRequests.requestedAt)] : [desc(approvalRequests.requestedAt)]))
      .limit(500);
    return this.hydrate(this.db, rows);
  }

  async get(ownerId: string, id: string): Promise<ApprovalRequest> {
    const row = (await this.db.select().from(approvalRequests).where(and(eq(approvalRequests.id, id), eq(approvalRequests.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Approval request");
    return this.toDto(row);
  }

  /** Ids of the still-pending requests of an execution (ExecutionDetail.pendingApprovals). */
  async pendingIds(executionId: string, db: DbOrTx = this.db): Promise<string[]> {
    const rows = await db.select({ id: approvalRequests.id }).from(approvalRequests).where(and(eq(approvalRequests.executionId, executionId), eq(approvalRequests.status, "pending"))).orderBy(asc(approvalRequests.requestedAt));
    return rows.map((r) => r.id);
  }

  /** `approvals` topic snapshot: everything still pending. */
  async pendingSnapshot(): Promise<ApprovalRequest[]> {
    const rows = await this.db.select().from(approvalRequests).where(eq(approvalRequests.status, "pending")).orderBy(asc(approvalRequests.requestedAt)).limit(500);
    return this.hydrate(this.db, rows);
  }

  /** Publish after the transaction that changed the request commits. */
  async publish(type: ApprovalTopicEvent["type"], id: string): Promise<void> {
    const row = (await this.db.select().from(approvalRequests).where(eq(approvalRequests.id, id)).limit(1))[0];
    if (!row) return;
    this.realtime.publish("approvals", { type, approval: await this.toDto(row) });
  }
}
