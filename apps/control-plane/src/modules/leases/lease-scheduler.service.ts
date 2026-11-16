import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { and, asc, eq } from "drizzle-orm";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { executions, userSettings } from "../../infra/db/schema/index.js";
import { DispatcherService } from "../executions/dispatcher.service.js";
import { EventWriterService } from "../executions/event-writer.service.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import { LeasesService } from "./leases.service.js";

export type AdmitOutcome = "dispatched" | "waiting" | "skipped";

const TICK_MS = 1000;

/**
 * Decides when a `queued` execution may be dispatched (T147): exclusive resources in its scope must all be leased
 * first. An execution that cannot get them stays `queued`, shows `waiting_for_resource`, and is promoted when the
 * holder lets go, or failed once the user's wait limit passes.
 */
@Injectable()
export class LeaseSchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(DispatcherService) private readonly dispatcher: DispatcherService,
    @Inject(LeasesService) private readonly leases: LeasesService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, TICK_MS);
    this.timer.unref();
    this.lifecycle.onLeasesReleased(() => {
      void this.tick().catch(() => undefined);
    });
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.ticking?.catch(() => undefined);
  }

  /**
   * Leases what the execution needs and enqueues its `start` job, or parks it as waiting. Errors from the queue
   * propagate so the caller decides how to fail the execution (submit does; the sweeper does too).
   */
  async admit(executionId: string): Promise<AdmitOutcome> {
    const step = await this.events.run(async (ctx) => {
      const row = await this.lifecycle.lock(ctx.tx, executionId);
      if (row.state !== "queued") return { outcome: "skipped" as const, transcriptVersion: row.transcriptVersion };
      const got = await this.leases.tryAcquire(ctx, executionId, row.resourceScope);
      if (got.ok) {
        if (row.activity === "waiting_for_resource") await this.lifecycle.setActivity(ctx, row, "idle", "platform");
        await ctx.tx.update(executions).set({ stateReason: null }).where(eq(executions.id, executionId));
        return { outcome: "dispatched" as const, transcriptVersion: row.transcriptVersion };
      }
      if (row.activity !== "waiting_for_resource") {
        const settings = (await ctx.tx.select({ limit: userSettings.resourceWaitLimitS }).from(userSettings).where(eq(userSettings.ownerId, row.ownerId)).limit(1))[0];
        await ctx.tx.update(executions).set({ stateReason: `waiting_for_resource: ${got.blocked.name}` }).where(eq(executions.id, executionId));
        await this.lifecycle.setActivity(ctx, row, "waiting_for_resource", "platform");
        await ctx.emit(executionId, { type: "execution.queued_waiting", actor: "platform", resourceId: got.blocked.id, payload: { resourceId: got.blocked.id, resourceName: got.blocked.name, waitLimitS: settings?.limit ?? null } });
      }
      return { outcome: "waiting" as const, transcriptVersion: row.transcriptVersion };
    });
    if (step.outcome === "dispatched") await this.dispatcher.enqueue("start", executionId, step.transcriptVersion);
    return step.outcome;
  }

  /** Fails waiters past their wait limit, then offers freed resources to the oldest waiters first. */
  tick(): Promise<void> {
    this.ticking ??= this.run().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async run(): Promise<void> {
    const waiting = await this.db
      .select({ id: executions.id, ownerId: executions.ownerId, createdAt: executions.createdAt, reason: executions.stateReason })
      .from(executions)
      .where(and(eq(executions.state, "queued"), eq(executions.activity, "waiting_for_resource")))
      .orderBy(asc(executions.createdAt), asc(executions.id));
    for (const w of waiting) {
      const limit = (await this.db.select({ limit: userSettings.resourceWaitLimitS }).from(userSettings).where(eq(userSettings.ownerId, w.ownerId)).limit(1))[0]?.limit ?? null;
      if (limit !== null && Date.now() - w.createdAt.getTime() > limit * 1000) {
        await this.failWaiter(w.id, limit, w.reason);
        continue;
      }
      try {
        await this.admit(w.id);
      } catch {
        await this.events
          .run(async (ctx) => {
            const row = await this.lifecycle.lock(ctx.tx, w.id);
            if (row.state === "queued") await this.lifecycle.failExecution(ctx, row, { code: "INTERNAL_ERROR", message: "The job queue is unavailable; the execution was not dispatched" });
          })
          .catch(() => undefined);
      }
    }
  }

  private async failWaiter(executionId: string, limitS: number, reason: string | null): Promise<void> {
    const what = reason?.startsWith("waiting_for_resource: ") ? reason.slice("waiting_for_resource: ".length) : "a resource";
    await this.events.run(async (ctx) => {
      const row = await this.lifecycle.lock(ctx.tx, executionId);
      if (row.state !== "queued") return;
      await this.lifecycle.failExecution(ctx, row, { code: "RESOURCE_UNAVAILABLE", message: `Waited longer than ${String(limitS)} s for ${what}` });
    });
  }
}
