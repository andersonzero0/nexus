import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { and, asc, eq, inArray, isNull, isNotNull } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { executions, resourceLeases, resources, toolInvocations, userSettings } from "../../infra/db/schema/index.js";
import { EnvironmentsService } from "../environments/environments.service.js";
import { DispatcherService } from "../executions/dispatcher.service.js";
import { EventWriterService } from "../executions/event-writer.service.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import { followsEnvironment } from "../resources/resources.service.js";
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
    @Inject(EnvironmentsService) private readonly environments: EnvironmentsService,
  ) {}

  private offEnvironment: (() => void) | undefined;

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, TICK_MS);
    this.timer.unref();
    this.lifecycle.onLeasesReleased(() => {
      void this.tick().catch(() => undefined);
      void this.resumeDeferredHolds().catch(() => undefined);
    });
    // An environment that comes back lets held calls resume; one that goes away ends any user control on it.
    this.offEnvironment = this.environments.onChange((c) => {
      void (async () => {
        const ids = (await this.db.select({ id: resources.id }).from(resources).where(followsEnvironment(c.environmentId))).map((r) => r.id);
        if (c.status === "running" || c.status === "deleting") await this.resumeHeldFor(ids); // deleting: the replayed call is denied, not left held forever
        else if (ids.length > 0) await this.db.update(resourceLeases).set({ releasedAt: new Date() }).where(and(inArray(resourceLeases.resourceId, ids), eq(resourceLeases.holderKind, "user_control"), isNull(resourceLeases.releasedAt)));
      })().catch(() => undefined);
    });
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.offEnvironment?.();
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
      // Spec 003 (R7): a conversation turn leases lazily at its first exclusive call (gateway), so a plain reply never waits here
      const got = row.leaseMode === "deferred" ? ({ ok: true } as const) : await this.leases.tryAcquire(ctx, executionId, row.resourceScope);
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

  /**
   * Queues a `continue` job for every running execution whose runner stopped because a call on one of `resourceIds`
   * was held. The replayed call is re-authorized with current state, so resuming is always safe.
   */
  async resumeHeldFor(resourceIds: readonly string[]): Promise<number> {
    if (resourceIds.length === 0) return 0;
    const rows = await this.db
      .selectDistinct({ id: executions.id, transcriptVersion: executions.transcriptVersion })
      .from(toolInvocations)
      .innerJoin(executions, eq(executions.id, toolInvocations.executionId))
      .where(and(eq(toolInvocations.status, "held"), inArray(toolInvocations.resourceId, [...resourceIds]), eq(executions.state, "running"), isNull(executions.runnerLeaseExpiresAt)));
    let n = 0;
    for (const r of rows) {
      try {
        await this.dispatcher.enqueue("continue", r.id, r.transcriptVersion, randomBytes(4).toString("hex"));
        n++;
      } catch {
        // no queue: the execution stays suspended and is picked up by the next resume
      }
    }
    return n;
  }

  /**
   * Spec 003 (R7): a turn whose call on an exclusive resource was held (`resource_in_use`) is suspended without a runner. When any
   * lease is freed, queue a `continue` for each of them, oldest request first; the replayed call re-tries the all-or-nothing
   * acquisition, so whoever the queue serves first wins and the others are held again.
   */
  async resumeDeferredHolds(): Promise<number> {
    const rows = await this.db
      .select({ id: executions.id, transcriptVersion: executions.transcriptVersion, requestedAt: toolInvocations.requestedAt })
      .from(toolInvocations)
      .innerJoin(executions, eq(executions.id, toolInvocations.executionId))
      .where(and(eq(toolInvocations.status, "held"), eq(toolInvocations.decisionReason, "resource_in_use"), eq(executions.state, "running"), isNull(executions.runnerLeaseExpiresAt)))
      .orderBy(asc(toolInvocations.requestedAt), asc(toolInvocations.id));
    const seen = new Set<string>();
    let n = 0;
    for (const r of rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      try {
        await this.dispatcher.enqueue("continue", r.id, r.transcriptVersion, randomBytes(4).toString("hex"));
        n++;
      } catch {
        // no queue: stays suspended until the next release
      }
    }
    return n;
  }

  /** Fails deferred holds that waited past the owner's wait limit (the same user setting that bounds a task's wait). */
  private async failExpiredDeferredHolds(): Promise<void> {
    const rows = await this.db
      .select({ id: executions.id, ownerId: executions.ownerId, requestedAt: toolInvocations.requestedAt })
      .from(toolInvocations)
      .innerJoin(executions, eq(executions.id, toolInvocations.executionId))
      .where(and(eq(toolInvocations.status, "held"), eq(toolInvocations.decisionReason, "resource_in_use"), eq(executions.state, "running"), isNotNull(executions.conversationId)));
    for (const r of rows) {
      const limit = (await this.db.select({ limit: userSettings.resourceWaitLimitS }).from(userSettings).where(eq(userSettings.ownerId, r.ownerId)).limit(1))[0]?.limit ?? null;
      if (limit === null || Date.now() - r.requestedAt.getTime() <= limit * 1000) continue;
      await this.events
        .run(async (ctx) => {
          const row = await this.lifecycle.lock(ctx.tx, r.id);
          if (row.state === "running") await this.lifecycle.failExecution(ctx, row, { code: "RESOURCE_UNAVAILABLE", message: `Waited longer than ${String(limit)} s for a resource another run was using` });
        })
        .catch(() => undefined);
    }
  }

  /** Fails waiters past their wait limit, then offers freed resources to the oldest waiters first. */
  tick(): Promise<void> {
    this.ticking ??= this.run().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async run(): Promise<void> {
    await this.failExpiredDeferredHolds();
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
