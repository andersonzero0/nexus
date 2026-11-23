import { Inject, Injectable } from "@nestjs/common";
import type { ApprovalRequest } from "@nexus/contracts";
import { isExpired, transitionApproval, transitionTool, type ApprovalStatus, DomainError } from "@nexus/domain";
import { and, eq } from "drizzle-orm";
import { NexusError, fromDomain, notFound } from "../../common/errors.js";
import { CRYPTO, type CryptoService } from "../../infra/crypto/crypto.service.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agentToolAssignments, approvalRequests, toolInvocations, tools } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";
import { EventWriterService, type TxContext } from "../executions/event-writer.service.js";
import type { ExecutionRow } from "../executions/execution-mapper.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import { openInput } from "../gateway/approval-flow.js";
import { AUTHORIZER, type Authorizer } from "../gateway/authorizer.js";
import { GatewayService } from "../gateway/gateway.service.js";
import { RunPromptRepository } from "../prompt/run-prompt.repository.js";
import { ApprovalViewService, type ApprovalRow } from "./approval-view.service.js";

type ToolRow = typeof tools.$inferSelect;
type Actor = "user" | "platform";

type Settled =
  | { readonly kind: "settled" }
  | { readonly kind: "already"; readonly status: ApprovalStatus }
  | { readonly kind: "run"; readonly exec: ExecutionRow; readonly invocationId: string; readonly tool: ToolRow; readonly input: Record<string, unknown>; readonly resourceId: string | null; readonly grantId: string | null };

const REJECTED = "rejected by user";
const EXPIRED = "approval expired";
const WIPE = { inputCiphertext: null, inputKeyVersion: null } as const;

/**
 * Approval continuation (T189, FR-041..FR-043, SC-010). The operation of an approval-required call runs ONLY here, only
 * after `pending → approved`, only with the sealed parameters stored when the request was made (the decision body cannot
 * carry parameters), and only after authorizing again with CURRENT grants. Reject, expiry and cancellation never run it.
 */
@Injectable()
export class ContinuationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(GatewayService) private readonly gateway: GatewayService,
    @Inject(AUTHORIZER) private readonly authorizer: Authorizer,
    @Inject(CRYPTO) private readonly crypto: CryptoService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ApprovalViewService) private readonly view: ApprovalViewService,
    @Inject(RunPromptRepository) private readonly runPrompts: RunPromptRepository,
  ) {
    // a request cancelled because its execution ended is announced like any other decision
    this.lifecycle.approvalDecided = (id) => {
      void this.view.publish("approval.decided", id).catch(() => undefined);
    };
  }

  // ---- public entry points ----------------------------------------------------------------------------------

  async approve(ownerId: string, id: string, note?: string): Promise<ApprovalRequest> {
    const out = await this.events.run((ctx) => this.decideApprove(ctx, ownerId, id, note));
    if (out.kind === "already") throw this.alreadyDecided(out.status);
    if (out.kind === "run") await this.runApproved(out);
    return this.view.get(ownerId, id);
  }

  async reject(ownerId: string, id: string, note?: string): Promise<ApprovalRequest> {
    const out = await this.events.run(async (ctx): Promise<Settled> => {
      const req = await this.lockPending(ctx, ownerId, id);
      if (req.status !== "pending") return { kind: "already", status: req.status as ApprovalStatus };
      const exec = await this.lifecycle.lock(ctx.tx, req.executionId);
      if (isExpired(req.expiresAt, new Date())) {
        await this.settleNegative(ctx, req, exec, "expired", EXPIRED, undefined, "platform");
        return { kind: "already", status: "expired" };
      }
      await this.settleNegative(ctx, req, exec, "rejected", REJECTED, note, "user");
      return { kind: "settled" };
    });
    if (out.kind === "already") throw this.alreadyDecided(out.status);
    return this.view.get(ownerId, id);
  }

  /** Sweeper entry (T190): an unanswered request past its expiry is a rejection, never an approval. */
  async expire(id: string): Promise<boolean> {
    return this.events.run(async (ctx) => {
      const req = (await ctx.tx.select().from(approvalRequests).where(eq(approvalRequests.id, id)).for("update").limit(1))[0];
      if (!req || req.status !== "pending" || !isExpired(req.expiresAt, new Date())) return false;
      const exec = await this.lifecycle.lock(ctx.tx, req.executionId);
      await this.settleNegative(ctx, req, exec, "expired", EXPIRED, undefined, "platform");
      return true;
    });
  }

  // ---- approve ----------------------------------------------------------------------------------------------

  private async lockPending(ctx: TxContext, ownerId: string, id: string): Promise<ApprovalRow> {
    const req = (await ctx.tx.select().from(approvalRequests).where(and(eq(approvalRequests.id, id), eq(approvalRequests.ownerId, ownerId))).for("update").limit(1))[0];
    if (!req) throw notFound("Approval request");
    return req;
  }

  private alreadyDecided(status: ApprovalStatus): NexusError {
    return new NexusError("APPROVAL_ALREADY_DECIDED", `The approval request was already ${status}`, { context: { status } });
  }

  private async decideApprove(ctx: TxContext, ownerId: string, id: string, note: string | undefined): Promise<Settled> {
    const req = await this.lockPending(ctx, ownerId, id);
    if (req.status !== "pending") return { kind: "already", status: req.status as ApprovalStatus };
    const exec = await this.lifecycle.lock(ctx.tx, req.executionId);
    const now = new Date();
    if (isExpired(req.expiresAt, now)) {
      await this.settleNegative(ctx, req, exec, "expired", EXPIRED, undefined, "platform");
      return { kind: "already", status: "expired" };
    }
    if (exec.cancelRequestedAt !== null) {
      await this.settleNegative(ctx, req, exec, "cancelled", "the execution is being cancelled", undefined, "platform");
      return { kind: "already", status: "cancelled" };
    }
    const inv = (await ctx.tx.select().from(toolInvocations).where(eq(toolInvocations.id, req.toolInvocationId)).for("update").limit(1))[0];
    const tool = (await ctx.tx.select().from(tools).where(eq(tools.key, req.operation)).limit(1))[0];
    if (!inv || inv.status !== "awaiting_approval" || !tool) {
      await this.settleNegative(ctx, req, exec, "cancelled", "the call is no longer waiting for approval", undefined, "platform");
      return { kind: "already", status: "cancelled" };
    }

    // The sealed input is the ONLY source of parameters; a missing, damaged or foreign blob is never run.
    const input = openInput(this.crypto, req);
    if (!input) return this.blocked(ctx, req, exec, inv.id, "denied", "INPUT_UNAVAILABLE", "the approved parameters are unavailable", note, tool);

    const assigned = (await ctx.tx.select({ id: agentToolAssignments.toolId }).from(agentToolAssignments).where(and(eq(agentToolAssignments.agentId, exec.agentId), eq(agentToolAssignments.toolId, tool.id))).limit(1))[0] !== undefined;
    const decision = await this.authorizer.authorize({ execution: exec, tool, assigned, resourceId: inv.resourceId, input, db: ctx.tx });
    if (decision.kind === "deny") return this.blocked(ctx, req, exec, inv.id, "denied", decision.code, decision.reason, note, tool);
    if (decision.kind === "hold") return this.blocked(ctx, req, exec, inv.id, "failed", "RESOURCE_UNAVAILABLE", `The resource was ${decision.reason === "user_control" ? "under user control" : "unavailable"} when the approved operation was about to run; it was not executed`, note, tool);
    const grantId = decision.grantId ?? null;

    transitionApproval("pending", "approved");
    transitionTool("awaiting_approval", "executing");
    await ctx.tx.update(approvalRequests).set({ status: "approved", decidedAt: now, decisionNote: note ?? null, ...WIPE }).where(eq(approvalRequests.id, req.id));
    await ctx.tx.update(toolInvocations).set({ status: "executing", decision: "allowed", decisionReason: null, startedAt: now, ...(grantId ? { grantId } : {}) }).where(eq(toolInvocations.id, inv.id));
    await ctx.emit(exec.id, { type: "approval.decided", actor: "user", approvalRequestId: req.id, toolInvocationId: inv.id, ...(req.resourceId ? { resourceId: req.resourceId } : {}), payload: { approvalRequestId: req.id, decision: "approved", ...(note ? { note } : {}) } });
    await ctx.emit(exec.id, { type: "tool.authorized", actor: "platform", stepId: inv.stepId, toolInvocationId: inv.id, approvalRequestId: req.id, payload: { decision: "allowed", ...(grantId ? { grantId } : {}) } });
    await ctx.emit(exec.id, { type: "tool.executing", actor: "platform", stepId: inv.stepId, toolInvocationId: inv.id, payload: {} });
    if (req.resourceId) await ctx.emit(exec.id, { type: "resource.in_use", actor: "platform", resourceId: req.resourceId, toolInvocationId: inv.id, payload: { resourceId: req.resourceId, resourceType: tool.resourceType ?? "" } });
    await this.auditDecision(ctx, req.ownerId, req, "approved", note);
    await this.audit.record(
      { actorKind: "agent", actorId: exec.agentId, action: "operation.allowed", targetKind: "tool", targetId: tool.id, executionId: exec.id, outcome: "success", details: { toolKey: tool.key, capabilityKey: req.capabilityKey, ...(req.resourceId ? { resourceId: req.resourceId } : {}), ...(grantId ? { grantId } : {}), approvalRequestId: req.id, params: req.paramsMasked } },
      ctx.tx,
    );
    this.announceDecided(ctx, req.id);
    return { kind: "run", exec, invocationId: inv.id, tool, input, resourceId: req.resourceId, grantId };
  }

  /** Approved by the user, but the operation may not (or can no longer) run: it is recorded as not executed. */
  private async blocked(ctx: TxContext, req: ApprovalRow, exec: ExecutionRow, invocationId: string, as: "denied" | "failed", code: string, reason: string, note: string | undefined, tool: ToolRow): Promise<Settled> {
    const now = new Date();
    transitionApproval("pending", "approved");
    transitionTool("awaiting_approval", as);
    await ctx.tx.update(approvalRequests).set({ status: "approved", decidedAt: now, decisionNote: note ?? null, outcome: "not_executed", ...WIPE }).where(eq(approvalRequests.id, req.id));
    await ctx.tx
      .update(toolInvocations)
      .set(as === "denied" ? { status: "denied", decision: "denied", decisionReason: reason, endedAt: now } : { status: "failed", error: { code, message: reason }, endedAt: now })
      .where(eq(toolInvocations.id, invocationId));
    await ctx.emit(exec.id, { type: "approval.decided", actor: "user", approvalRequestId: req.id, toolInvocationId: invocationId, payload: { approvalRequestId: req.id, decision: "approved", ...(note ? { note } : {}) } });
    if (as === "denied") await ctx.emit(exec.id, { type: "tool.denied", actor: "platform", toolInvocationId: invocationId, approvalRequestId: req.id, ...(req.resourceId ? { resourceId: req.resourceId } : {}), payload: { reason, code } });
    else await ctx.emit(exec.id, { type: "tool.failed", actor: "platform", toolInvocationId: invocationId, approvalRequestId: req.id, payload: { durationMs: 0, error: { code, message: reason } } });
    await this.auditDecision(ctx, req.ownerId, req, "approved", note);
    await this.audit.record(
      { actorKind: "agent", actorId: exec.agentId, action: "operation.denied", targetKind: "tool", targetId: tool.id, executionId: exec.id, outcome: "denied", details: { toolKey: tool.key, reason, code, capabilityKey: req.capabilityKey, ...(req.resourceId ? { resourceId: req.resourceId } : {}), approvalRequestId: req.id, params: req.paramsMasked } },
      ctx.tx,
    );
    await this.lifecycle.resumeAfterApproval(ctx, exec.id);
    this.announceDecided(ctx, req.id);
    return { kind: "settled" };
  }

  /** After the commit: run the approved operation, record what happened, hand the execution back. */
  private async runApproved(r: Extract<Settled, { kind: "run" }>): Promise<void> {
    let status: "succeeded" | "failed" | "other" = "other";
    try {
      const res = await this.gateway.executeApproved(r.exec, r.invocationId, r.tool, r.input, r.resourceId, r.grantId);
      status = res.status === "succeeded" ? "succeeded" : "failed";
    } finally {
      await this.events.run(async (ctx) => {
        await ctx.tx.update(approvalRequests).set({ outcome: status === "succeeded" ? "executed_succeeded" : "executed_failed" }).where(eq(approvalRequests.toolInvocationId, r.invocationId));
        await this.lifecycle.resumeAfterApproval(ctx, r.exec.id);
        const row = (await ctx.tx.select({ id: approvalRequests.id }).from(approvalRequests).where(eq(approvalRequests.toolInvocationId, r.invocationId)).limit(1))[0];
        if (row) this.announceDecided(ctx, row.id);
      });
    }
  }

  // ---- reject / expire / cancel ------------------------------------------------------------------------------

  /** `pending → rejected | expired | cancelled`: the operation is never executed; the agent is told why. */
  private async settleNegative(ctx: TxContext, req: ApprovalRow, exec: ExecutionRow, to: "rejected" | "expired" | "cancelled", reason: string, note: string | undefined, actor: Actor): Promise<void> {
    try {
      transitionApproval(req.status as ApprovalStatus, to);
    } catch (e) {
      throw e instanceof DomainError ? fromDomain(e) : e;
    }
    const now = new Date();
    await ctx.tx.update(approvalRequests).set({ status: to, decidedAt: now, decisionNote: note ?? (to === "rejected" ? null : reason), outcome: "not_executed", ...WIPE }).where(eq(approvalRequests.id, req.id));
    const code = to === "rejected" ? "APPROVAL_REJECTED" : to === "expired" ? "APPROVAL_EXPIRED" : "CANCELLED";
    await ctx.tx.update(toolInvocations).set({ status: to === "cancelled" ? "cancelled" : "rejected", decisionReason: reason, endedAt: now }).where(and(eq(toolInvocations.id, req.toolInvocationId), eq(toolInvocations.status, "awaiting_approval")));
    await ctx.emit(exec.id, { type: "approval.decided", actor, approvalRequestId: req.id, toolInvocationId: req.toolInvocationId, ...(req.resourceId ? { resourceId: req.resourceId } : {}), payload: { approvalRequestId: req.id, decision: to, ...(note ? { note } : {}) } });
    // spec 004 (R19): a decision of the owner against the call is a permission denial in the run's quality signals
    if (to !== "cancelled") await this.runPrompts.incrementPermissionDenials(ctx.tx, exec.id);
    if (to !== "cancelled") await ctx.emit(exec.id, { type: "tool.denied", actor: "platform", toolInvocationId: req.toolInvocationId, approvalRequestId: req.id, ...(req.resourceId ? { resourceId: req.resourceId } : {}), payload: { reason, code } });
    await this.auditDecision(ctx, req.ownerId, req, to, note, actor);
    await this.lifecycle.resumeAfterApproval(ctx, exec.id);
    this.announceDecided(ctx, req.id);
  }

  private async auditDecision(ctx: TxContext, ownerId: string, req: ApprovalRow, decision: string, note: string | undefined, actor: Actor = "user"): Promise<void> {
    await this.audit.record(
      {
        actorKind: actor,
        actorId: actor === "user" ? ownerId : null,
        action: "approval.decided",
        targetKind: "approval_request",
        targetId: req.id,
        executionId: req.executionId,
        outcome: decision === "approved" ? "success" : "denied",
        details: { decision, operation: req.operation, capabilityKey: req.capabilityKey, ...(req.resourceId ? { resourceId: req.resourceId } : {}), params: req.paramsMasked, ...(note ? { note } : {}) },
      },
      ctx.tx,
    );
  }

  private announceDecided(ctx: TxContext, id: string): void {
    ctx.afterCommit(() => {
      void this.view.publish("approval.decided", id).catch(() => undefined);
    });
  }
}

