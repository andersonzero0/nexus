import { Inject, Injectable } from "@nestjs/common";
import type { ToolCallResponse } from "@nexus/contracts";
import { effectiveExpiryS, expiryOf, uuidv7 } from "@nexus/domain";
import { eq } from "drizzle-orm";
import { CRYPTO, type CryptoService } from "../../infra/crypto/crypto.service.js";
import { toolInvocations, userSettings, approvalRequests } from "../../infra/db/schema/index.js";
import { ApprovalViewService } from "../approvals/approval-view.service.js";
import { EventWriterService, type TxContext } from "../executions/event-writer.service.js";
import type { ExecutionRow } from "../executions/execution-mapper.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import type { AuthDecision } from "./authorizer.js";

/**
 * What is sealed for a request: the real input, bound to the request and invocation it was made for. AES-GCM already
 * detects any change to the ciphertext; the ids stop a valid blob from one request being moved onto another.
 */
export interface SealedInput {
  readonly v: 1;
  readonly approvalId: string;
  readonly invocationId: string;
  readonly input: Record<string, unknown>;
}

export const sealInput = (crypto: CryptoService, s: SealedInput): { ciphertext: Buffer; keyVersion: number } => crypto.encrypt(JSON.stringify(s));

/** The sealed input of a request, or `undefined` when it is gone, damaged, or belongs to another request. */
export function openInput(crypto: CryptoService, req: { id: string; toolInvocationId: string; inputCiphertext: Buffer | null; inputKeyVersion: number | null }): Record<string, unknown> | undefined {
  if (!req.inputCiphertext || req.inputKeyVersion === null) return undefined;
  try {
    const s = JSON.parse(crypto.decrypt({ ciphertext: req.inputCiphertext, keyVersion: req.inputKeyVersion })) as Partial<Record<keyof SealedInput, unknown>>;
    if (s.v !== 1 || s.approvalId !== req.id || s.invocationId !== req.toolInvocationId || s.input === null || typeof s.input !== "object") return undefined;
    return s.input as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export interface ApprovalRequestArgs {
  readonly exec: ExecutionRow;
  readonly invocationId: string;
  readonly stepId: string;
  readonly toolKey: string;
  readonly resourceId: string | null;
  /** The real, validated input: sealed (encrypted) so the approved operation runs with exactly these parameters. */
  readonly input: Record<string, unknown>;
  /** Masked + redacted parameters: the only form that is ever shown or persisted in the clear. */
  readonly paramsMasked: unknown;
  readonly decision: Extract<AuthDecision, { kind: "require_approval" }>;
}

/**
 * Gateway step 7, `require_approval` (T188): creates the `approval_requests` row inside the gateway's transaction,
 * parks the invocation in `awaiting_approval` and moves the execution to `waiting_for_approval`. Nothing executes
 * here — the operation can only run from `ContinuationService` after an explicit approve (FR-041, SC-010).
 */
@Injectable()
export class ApprovalFlow {
  constructor(
    @Inject(CRYPTO) private readonly crypto: CryptoService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(ApprovalViewService) private readonly view: ApprovalViewService,
    @Inject(EventWriterService) private readonly events: EventWriterService,
  ) {}

  async request(ctx: TxContext, a: ApprovalRequestArgs): Promise<ToolCallResponse> {
    const { exec, decision } = a;
    const settings = (await ctx.tx.select({ expiry: userSettings.approvalExpiryS }).from(userSettings).where(eq(userSettings.ownerId, exec.ownerId)).limit(1))[0];
    const requestedAt = new Date();
    const expiresAt = expiryOf(requestedAt, effectiveExpiryS(decision.expiryS, settings?.expiry ?? null));
    const id = uuidv7();
    const sealed = sealInput(this.crypto, { v: 1, approvalId: id, invocationId: a.invocationId, input: a.input });
    await ctx.tx.insert(approvalRequests).values({
      id,
      ownerId: exec.ownerId,
      executionId: exec.id,
      agentId: exec.agentId,
      resourceId: a.resourceId,
      toolInvocationId: a.invocationId,
      capabilityKey: decision.capabilityKey,
      operation: a.toolKey,
      paramsMasked: a.paramsMasked,
      inputCiphertext: sealed.ciphertext,
      inputKeyVersion: sealed.keyVersion,
      policyId: decision.policyId ?? null,
      status: "pending",
      requestedAt,
      expiresAt,
    });
    await ctx.tx
      .update(toolInvocations)
      .set({
        status: "awaiting_approval",
        decision: "approval_required",
        decisionReason: `approval required for ${decision.capabilityKey}`,
        approvalRequestId: id,
        ...(decision.policyId ? { policyId: decision.policyId } : {}),
        ...(decision.grantId ? { grantId: decision.grantId } : {}),
      })
      .where(eq(toolInvocations.id, a.invocationId));
    await ctx.emit(exec.id, {
      type: "approval.requested",
      actor: "platform",
      stepId: a.stepId,
      toolInvocationId: a.invocationId,
      approvalRequestId: id,
      ...(a.resourceId ? { resourceId: a.resourceId } : {}),
      payload: { approvalRequestId: id, operation: a.toolKey, ...(a.resourceId ? { resourceId: a.resourceId } : {}), paramsMasked: a.paramsMasked, ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}) },
    });
    // The first request parks the execution; later ones (parallel calls of the same step) find it already waiting.
    if (exec.state === "running") await this.lifecycle.applyState(ctx, exec, { to: "waiting_for_approval", actor: "platform", reason: "approval required", activity: "waiting_for_approval" });
    ctx.afterCommit(() => {
      void this.view.publish("approval.created", id).catch(() => undefined);
    });
    return { status: "pending_approval", invocationId: a.invocationId, approvalRequestId: id };
  }
}
