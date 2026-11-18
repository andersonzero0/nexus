import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { and, eq, inArray, isNotNull, lt } from "drizzle-orm";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { executions, toolInvocations } from "../../infra/db/schema/index.js";
import { EventWriterService } from "./event-writer.service.js";
import { LifecycleService } from "./lifecycle.service.js";

export const RECOVERY_SWEEP_INTERVAL_MS = 5_000;

/**
 * Lease sweeper and restart recovery (T215, SC-009, FR-055). A runner proves it is alive by renewing
 * `runner_lease_expires_at`; when the lease runs out (the runner or the whole platform was killed) the execution cannot
 * be resumed safely, so it becomes `interrupted` instead of staying `running` forever. Tool calls that were executing
 * are `outcome_unknown`: the platform cannot tell whether the side effect happened, so it never runs them again
 * (the execution token is revoked by the terminal state, and a replayed idempotency key answers from the stored row).
 *
 * Runs once at startup and then on an interval. Healthy runs (live lease), runs that wait for a `continue` job (no runner
 * attached), queued, paused and approval-waiting executions are never touched.
 */
@Injectable()
export class RecoveryService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private sweeping: Promise<number> | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.sweep().catch(() => undefined);
    this.timer = setInterval(() => {
      void this.sweep().catch(() => undefined);
    }, RECOVERY_SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Interrupts every execution whose runner lease has expired; returns how many. Concurrent calls share one sweep. */
  sweep(now: Date = new Date()): Promise<number> {
    this.sweeping ??= this.doSweep(now).finally(() => {
      this.sweeping = undefined;
    });
    return this.sweeping;
  }

  private async doSweep(now: Date): Promise<number> {
    const stale = await this.db
      .select({ id: executions.id })
      .from(executions)
      .where(and(inArray(executions.state, ["initializing", "running"]), isNotNull(executions.runnerLeaseExpiresAt), lt(executions.runnerLeaseExpiresAt, now)));
    let n = 0;
    for (const { id } of stale) if (await this.interrupt(id, now)) n++;
    return n;
  }

  private async interrupt(id: string, now: Date): Promise<boolean> {
    return this.events.run(async (ctx) => {
      const row = await this.lifecycle.lock(ctx.tx, id);
      // re-check under the lock: the runner may have renewed its lease or finished since the scan
      const stillStale = (row.state === "initializing" || row.state === "running") && row.runnerLeaseExpiresAt !== null && row.runnerLeaseExpiresAt < now;
      if (!stillStale) return false;
      const unknown = await ctx.tx
        .update(toolInvocations)
        .set({ status: "outcome_unknown", endedAt: now })
        .where(and(eq(toolInvocations.executionId, id), eq(toolInvocations.status, "executing")))
        .returning({ id: toolInvocations.id, safeToRetry: toolInvocations.safeToRetry });
      for (const inv of unknown) {
        await ctx.emit(id, { type: "tool.outcome_unknown", actor: "platform", toolInvocationId: inv.id, payload: { safeToRetry: inv.safeToRetry } });
      }
      await this.lifecycle.applyState(ctx, row, {
        to: "interrupted",
        actor: "platform",
        reason: unknown.length > 0 ? "the platform stopped while a tool call was running; its outcome is unknown" : "the runner stopped responding (platform restart or crash)",
        error: { code: "INTERRUPTED", message: unknown.length > 0 ? "Execution interrupted; a tool call's outcome is unknown" : "Execution interrupted by a platform restart or runner crash" },
      });
      return true;
    });
  }
}
