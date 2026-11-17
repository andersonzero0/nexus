import { Inject, Injectable } from "@nestjs/common";
import type { ExecutionDetail, ExecutionListQuery, ExecutionStep, ExecutionSummary, Page, ToolInvocation } from "@nexus/contracts";
import { and, asc, desc, eq, gte, lte, lt, or, type SQL } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { executionSteps, executions, toolInvocations } from "../../infra/db/schema/index.js";
import { ApprovalViewService } from "../approvals/approval-view.service.js";
import { EXECUTION_EVENT_SOURCE, type ExecutionEventSource, type WireEvent } from "../realtime/event-source.js";
import { toDetail, toSummary, type ExecutionRow } from "./execution-mapper.js";

const encodeCursor = (r: ExecutionRow): string => Buffer.from(JSON.stringify({ t: r.createdAt.toISOString(), id: r.id })).toString("base64url");
function decodeCursor(c: string): { t: Date; id: string } {
  try {
    const o = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as { t?: string; id?: string };
    if (typeof o.t !== "string" || typeof o.id !== "string" || Number.isNaN(Date.parse(o.t))) throw new Error("bad");
    return { t: new Date(o.t), id: o.id };
  } catch {
    throw new NexusError("VALIDATION_FAILED", "Invalid cursor", { issues: [{ path: ["cursor"], message: "invalid" }] });
  }
}

@Injectable()
export class ExecutionsQueryService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EXECUTION_EVENT_SOURCE) private readonly eventSource: ExecutionEventSource,
    @Inject(ApprovalViewService) private readonly approvals: ApprovalViewService,
  ) {}

  async list(ownerId: string, q: ExecutionListQuery): Promise<Page<ExecutionSummary>> {
    const conds: Array<SQL | undefined> = [eq(executions.ownerId, ownerId)];
    if (q.agentId) conds.push(eq(executions.agentId, q.agentId));
    if (q.state) conds.push(eq(executions.state, q.state));
    if (q.from) conds.push(gte(executions.createdAt, new Date(q.from)));
    if (q.to) conds.push(lte(executions.createdAt, new Date(q.to)));
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      conds.push(or(lt(executions.createdAt, c.t), and(eq(executions.createdAt, c.t), lt(executions.id, c.id))));
    }
    const rows = await this.db
      .select()
      .from(executions)
      .where(and(...conds))
      .orderBy(desc(executions.createdAt), desc(executions.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { items: page.map(toSummary), nextCursor: rows.length > q.limit && last ? encodeCursor(last) : null };
  }

  /** Recent executions for the `executions` topic snapshot. */
  async recent(limit = 50): Promise<ExecutionSummary[]> {
    const rows = await this.db.select().from(executions).orderBy(desc(executions.createdAt), desc(executions.id)).limit(limit);
    return rows.map(toSummary);
  }

  private async owned(ownerId: string, id: string): Promise<ExecutionRow> {
    const row = (await this.db.select().from(executions).where(and(eq(executions.id, id), eq(executions.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Execution");
    return row;
  }

  async detail(ownerId: string, id: string): Promise<ExecutionDetail> {
    const row = await this.owned(ownerId, id);
    return toDetail(row, await this.approvals.pendingIds(id));
  }

  async events(ownerId: string, id: string, afterSeq: number, limit: number): Promise<WireEvent[]> {
    await this.owned(ownerId, id);
    return this.eventSource.readAfter(id, afterSeq, limit);
  }

  async steps(ownerId: string, id: string): Promise<ExecutionStep[]> {
    await this.owned(ownerId, id);
    const rows = await this.db.select().from(executionSteps).where(eq(executionSteps.executionId, id)).orderBy(asc(executionSteps.index));
    return rows.map((s) => ({
      id: s.id,
      executionId: s.executionId,
      index: s.index,
      status: s.status as ExecutionStep["status"],
      modelId: s.modelId,
      providerKind: s.providerKind,
      stopReason: s.stopReason,
      usage: s.usage,
      estCostUsd: s.estCostUsd === null ? null : Number(s.estCostUsd),
      retries: s.retries,
      captureAvailable: s.captureBlobId !== null,
      startedAt: s.startedAt.toISOString(),
      endedAt: s.endedAt ? s.endedAt.toISOString() : null,
    }));
  }

  async toolInvocations(ownerId: string, id: string): Promise<ToolInvocation[]> {
    await this.owned(ownerId, id);
    const rows = await this.db.select().from(toolInvocations).where(eq(toolInvocations.executionId, id)).orderBy(asc(toolInvocations.requestedAt), asc(toolInvocations.id));
    return rows.map((t) => ({
      id: t.id,
      executionId: t.executionId,
      stepId: t.stepId,
      toolCallId: t.toolCallId,
      toolKey: t.toolKey,
      resourceId: t.resourceId,
      capabilityKey: t.capabilityKey,
      params: t.params,
      decision: t.decision as ToolInvocation["decision"],
      decisionReason: t.decisionReason,
      status: t.status as ToolInvocation["status"],
      resultSummary: t.resultSummary,
      truncated: t.truncated,
      error: t.error,
      requestedAt: t.requestedAt.toISOString(),
      startedAt: t.startedAt ? t.startedAt.toISOString() : null,
      endedAt: t.endedAt ? t.endedAt.toISOString() : null,
    }));
  }
}
