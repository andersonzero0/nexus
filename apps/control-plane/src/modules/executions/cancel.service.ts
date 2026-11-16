import { Inject, Injectable, Optional } from "@nestjs/common";
import { EXECUTION_CONTROL_CHANNEL, type CancelResult, type ExecutionState } from "@nexus/contracts";
import { isTerminal } from "@nexus/domain";
import { and, eq, inArray } from "drizzle-orm";
import type { Redis } from "ioredis";
import { notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { executions } from "../../infra/db/schema/index.js";
import { REDIS_PUBLISHER } from "../../infra/queue/queue.module.js";
import { AuditService } from "../audit/audit.service.js";
import { EventWriterService } from "./event-writer.service.js";
import { LifecycleService } from "./lifecycle.service.js";

const ACTIVE = ["queued", "initializing", "running", "waiting_for_approval", "paused"] as const;

/** `POST /executions/:id/cancel` (T096, FR-016, SC-008): idempotent; fast path via Redis, authoritative via heartbeat. */
@Injectable()
export class CancelService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() @Inject(REDIS_PUBLISHER) private readonly redis: Redis | undefined,
  ) {}

  async cancel(ownerId: string, executionId: string): Promise<CancelResult> {
    const owned = (await this.db.select({ id: executions.id }).from(executions).where(and(eq(executions.id, executionId), eq(executions.ownerId, ownerId))).limit(1))[0];
    if (!owned) throw notFound("Execution");
    const signalRunner = await this.events.run(async (ctx) => {
      const row = await this.lifecycle.lock(ctx.tx, executionId);
      if (isTerminal(row.state as ExecutionState)) return { state: row.state as ExecutionState, signal: false };
      const now = new Date();
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "execution.cancel_requested", targetKind: "execution", targetId: executionId, executionId, outcome: "success" }, ctx.tx);
      const runnerGone = row.runnerId === null || row.runnerLeaseExpiresAt === null || row.runnerLeaseExpiresAt < now;
      // queued, or no live runner (e.g. paused / waiting for approval / dead runner): nobody can observe the signal → cancel now
      if (row.state === "queued" || runnerGone) {
        const done = await this.lifecycle.applyState(ctx, row, { to: "cancelled", actor: "user", reason: "cancelled by user" });
        return { state: done.state as ExecutionState, signal: false };
      }
      if (row.cancelRequestedAt === null) {
        await ctx.tx.update(executions).set({ cancelRequestedAt: now }).where(eq(executions.id, executionId));
        await ctx.emit(executionId, { type: "warning", actor: "user", payload: { code: "CANCEL_REQUESTED", message: "Cancellation requested; stopping before the next action" } });
      }
      return { state: row.state as ExecutionState, signal: true };
    });
    if (signalRunner.signal) await this.publishSignal(executionId);
    return { state: signalRunner.state };
  }

  private async publishSignal(executionId: string): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.publish(EXECUTION_CONTROL_CHANNEL, JSON.stringify({ executionId, signal: "cancel" }));
    } catch {
      // best-effort: the heartbeat and the gateway enforce the cancel authoritatively
    }
  }

  async cancelActiveForAgent(ownerId: string, agentId: string): Promise<number> {
    const rows = await this.db.select({ id: executions.id }).from(executions).where(and(eq(executions.agentId, agentId), eq(executions.ownerId, ownerId), inArray(executions.state, [...ACTIVE])));
    for (const r of rows) await this.cancel(ownerId, r.id);
    return rows.length;
  }
}
