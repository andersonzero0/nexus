import { Inject, Injectable } from "@nestjs/common";
import type { ExecutionDetail, ExecutionListQuery, ExecutionStep, ExecutionSummary, ModelCapture, Page, ToolInvocation, ToolOutput } from "@nexus/contracts";
import { and, asc, desc, eq, gte, isNull, lte, lt, or, type SQL } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { blobs, conversations, executionSteps, executions, toolInvocations, userSettings } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { ApprovalViewService } from "../approvals/approval-view.service.js";
import { EXECUTION_EVENT_SOURCE, type ExecutionEventSource, type WireEvent } from "../realtime/event-source.js";
import { RunPromptRepository } from "../prompt/run-prompt.repository.js";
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
    @Inject(BLOB_STORE) private readonly blobStore: BlobStore,
    @Inject(RunPromptRepository) private readonly runPrompts: RunPromptRepository,
    @Inject(RedactionService) private readonly redaction: RedactionService,
  ) {}

  async list(ownerId: string, q: ExecutionListQuery): Promise<Page<ExecutionSummary>> {
    const conds: Array<SQL | undefined> = [eq(executions.ownerId, ownerId)];
    // Spec 003: conversation turns are not tasks; `kind=all` includes them (default `task`, FR-022, FR-034).
    if (q.kind !== "all") conds.push(isNull(executions.conversationId));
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
    const rows = await this.db.select().from(executions).where(isNull(executions.conversationId)).orderBy(desc(executions.createdAt), desc(executions.id)).limit(limit);
    return rows.map(toSummary);
  }

  private async owned(ownerId: string, id: string): Promise<ExecutionRow> {
    const row = (await this.db.select().from(executions).where(and(eq(executions.id, id), eq(executions.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Execution");
    return row;
  }

  async detail(ownerId: string, id: string): Promise<ExecutionDetail> {
    const row = await this.owned(ownerId, id);
    const conversation =
      row.conversationId !== null && row.turnNumber !== null && row.turnKind !== null
        ? ((await this.db.select({ id: conversations.id, title: conversations.title }).from(conversations).where(eq(conversations.id, row.conversationId)).limit(1))[0] ?? null)
        : null;
    const stored = await this.runPrompts.findByExecution(this.db, id);
    return toDetail(
      row,
      await this.approvals.pendingIds(id),
      conversation && row.turnNumber !== null && row.turnKind !== null ? { id: conversation.id, title: conversation.title, turnNumber: row.turnNumber, kind: row.turnKind as "reply" | "handoff" } : null,
      stored ? { baseMode: stored.baseMode, baseVersion: stored.baseVersion } : null,
    );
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

  /** The full bounded output of one call (FR-052): the stored blob when the model saw a shortened version, else the summary. */
  async toolOutput(ownerId: string, executionId: string, invocationId: string): Promise<ToolOutput> {
    await this.owned(ownerId, executionId);
    const inv = (await this.db.select().from(toolInvocations).where(and(eq(toolInvocations.id, invocationId), eq(toolInvocations.executionId, executionId))).limit(1))[0];
    if (!inv) throw notFound("Tool call");
    let text: string;
    if (inv.resultBlobId) {
      const blob = await this.blobStore.get(inv.resultBlobId).catch(() => undefined);
      if (!blob) throw notFound("Tool output");
      text = blob.data.toString("utf8");
    } else if (Array.isArray(inv.resultSummary)) {
      text = (inv.resultSummary as Array<{ type?: string; text?: string }>).map((p) => (p.type === "text" && typeof p.text === "string" ? p.text : `[${p.type ?? "content"}]`)).join("\n");
    } else {
      throw notFound("Tool output");
    }
    // stored output was redacted on the way in; secrets registered since then are masked again on the way out
    text = this.redaction.redact(text);
    return { invocationId, text, sizeBytes: Buffer.byteLength(text), truncatedForModel: inv.truncated };
  }

  /** Redacted request/response of one model call (FR-054). 404 when capture is off, was never taken, or has expired. */
  async modelCapture(ownerId: string, executionId: string, stepId: string): Promise<ModelCapture> {
    const exec = await this.owned(ownerId, executionId);
    const step = (await this.db.select().from(executionSteps).where(and(eq(executionSteps.id, stepId), eq(executionSteps.executionId, executionId))).limit(1))[0];
    if (!step) throw notFound("Step");
    const settings = (await this.db.select({ on: userSettings.modelCaptureEnabled }).from(userSettings).where(eq(userSettings.ownerId, exec.ownerId)).limit(1))[0];
    if (settings?.on === false || !step.captureBlobId) throw notFound("Model capture");
    const row = (await this.db.select({ deleteAfter: blobs.deleteAfter }).from(blobs).where(eq(blobs.id, step.captureBlobId)).limit(1))[0];
    if (!row || (row.deleteAfter !== null && row.deleteAfter <= new Date())) throw notFound("Model capture");
    const blob = await this.blobStore.get(step.captureBlobId).catch(() => undefined);
    if (!blob) throw notFound("Model capture");
    const parsed = JSON.parse(blob.data.toString("utf8")) as { request?: unknown; response?: unknown; usage?: ModelCapture["usage"]; estCostUsd?: number | null };
    // re-redact on read: the control plane never trusts what was stored earlier
    const safe = this.redaction.redactJson(parsed);
    return { stepId, request: safe.request ?? null, response: safe.response ?? null, usage: safe.usage ?? step.usage, estCostUsd: safe.estCostUsd ?? (step.estCostUsd === null ? null : Number(step.estCostUsd)) };
  }
}
