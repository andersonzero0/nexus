import { randomBytes } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { EXECUTION_CONTROL_CHANNEL, type PauseResult } from "@nexus/contracts";
import { isTerminal, pauseSupport } from "@nexus/domain";
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { executions } from "../../infra/db/schema/index.js";
import { REDIS_PUBLISHER } from "../../infra/queue/queue.module.js";
import { AuditService } from "../audit/audit.service.js";
import { DispatcherService } from "./dispatcher.service.js";
import { EventWriterService } from "./event-writer.service.js";
import type { ExecutionRow } from "./execution-mapper.js";
import { LifecycleService } from "./lifecycle.service.js";

const runnerIsLive = (row: ExecutionRow): boolean => row.runnerId !== null && row.runnerLeaseExpiresAt !== null && row.runnerLeaseExpiresAt > new Date();

/**
 * `POST /executions/:id/pause|resume` (T192, FR-017). A pause is a REQUEST that the runner honours at the next step
 * boundary (its heartbeat carries `controls.pause`), so nothing is torn mid-action: leases and the transcript stay as
 * they are. `resume` turns `paused → running` and queues a `continue` job.
 */
@Injectable()
export class PauseService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(DispatcherService) private readonly dispatcher: DispatcherService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() @Inject(REDIS_PUBLISHER) private readonly redis: Redis | undefined,
  ) {}

  private async assertOwned(ownerId: string, id: string): Promise<void> {
    const owned = (await this.db.select({ id: executions.id }).from(executions).where(and(eq(executions.id, id), eq(executions.ownerId, ownerId))).limit(1))[0];
    if (!owned) throw notFound("Execution");
  }

  async pause(ownerId: string, executionId: string): Promise<PauseResult> {
    await this.assertOwned(ownerId, executionId);
    const out = await this.events.run(async (ctx): Promise<PauseResult & { signal: boolean }> => {
      const row = await this.lifecycle.lock(ctx.tx, executionId);
      if (row.state === "paused") return { state: "paused", pauseRequested: false, signal: false };
      if (row.state !== "running") throw new NexusError("INVALID_TRANSITION", `A ${row.state} execution cannot be paused`, { context: { state: row.state } });
      const support = pauseSupport(row.agentSnapshot.providerKind);
      if (!support.supported) throw new NexusError("PAUSE_UNSUPPORTED", support.reason ?? "This execution cannot be paused", { status: 409 });
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "execution.pause_requested", targetKind: "execution", targetId: executionId, executionId, outcome: "success" }, ctx.tx);
      // `running` with no runner attached (suspended on a hold): nobody can reach a step boundary, so pause right away
      if (!runnerIsLive(row)) {
        await ctx.tx.update(executions).set({ pauseRequestedAt: new Date() }).where(eq(executions.id, executionId));
        const done = await this.lifecycle.applyState(ctx, row, { to: "paused", actor: "user", reason: "paused by user" });
        return { state: done.state as PauseResult["state"], pauseRequested: false, signal: false };
      }
      if (row.pauseRequestedAt === null) {
        await ctx.tx.update(executions).set({ pauseRequestedAt: new Date() }).where(eq(executions.id, executionId));
        await ctx.emit(executionId, { type: "warning", actor: "user", payload: { code: "PAUSE_REQUESTED", message: "Pause requested; stopping at the next step boundary" } });
      }
      return { state: "running", pauseRequested: true, signal: row.pauseRequestedAt === null };
    });
    if (out.signal) await this.publish(executionId);
    return { state: out.state, pauseRequested: out.pauseRequested };
  }

  async resume(ownerId: string, executionId: string): Promise<PauseResult> {
    await this.assertOwned(ownerId, executionId);
    return this.events.run(async (ctx): Promise<PauseResult> => {
      const row = await this.lifecycle.lock(ctx.tx, executionId);
      if (row.state === "running" && row.pauseRequestedAt !== null) {
        // the pause never took effect (the runner has not reached a step boundary yet): withdraw it
        await ctx.tx.update(executions).set({ pauseRequestedAt: null }).where(eq(executions.id, executionId));
        return { state: "running", pauseRequested: false };
      }
      if (row.state === "running") return { state: "running", pauseRequested: false };
      if (row.state !== "paused") throw new NexusError("INVALID_TRANSITION", isTerminal(row.state as never) ? `A ${row.state} execution cannot be resumed` : `A ${row.state} execution is not paused`, { context: { state: row.state } });
      await ctx.tx.update(executions).set({ pauseRequestedAt: null }).where(eq(executions.id, executionId));
      await this.lifecycle.applyState(ctx, row, { to: "running", actor: "user", reason: "resumed by user", activity: "thinking" });
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "execution.resumed", targetKind: "execution", targetId: executionId, executionId, outcome: "success" }, ctx.tx);
      ctx.afterCommit(() => {
        void this.dispatcher.enqueue("continue", executionId, row.transcriptVersion, randomBytes(4).toString("hex")).catch(() => undefined);
      });
      return { state: "running", pauseRequested: false };
    });
  }

  private async publish(executionId: string): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.publish(EXECUTION_CONTROL_CHANNEL, JSON.stringify({ executionId, signal: "pause" }));
    } catch {
      // best-effort: the heartbeat carries the authoritative flag
    }
  }
}
