import { Inject, Injectable } from "@nestjs/common";
import { uuidv7 } from "@nexus/domain";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { executions, resourceLeases, resources } from "../../infra/db/schema/index.js";
import { StreamProxyService } from "../environments/stream-proxy/stream-proxy.service.js";
import { AuditService } from "../audit/audit.service.js";
import { EventWriterService } from "../executions/event-writer.service.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { LeaseSchedulerService } from "../leases/lease-scheduler.service.js";

type ResourceRow = typeof resources.$inferSelect;
const TERMINAL = ["completed", "failed", "cancelled", "interrupted"];

/**
 * User take-control (FR-048/049). The desktop and the browser of an environment share one screen, so taking control
 * of either holds BOTH: agent calls on them become `held` (the authorizer sees the `user_control` lease), the
 * execution that held the exclusive lease is displaced and gets it back, unchanged, when the user hands control back.
 */
@Injectable()
export class ControlService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(StreamProxyService) private readonly stream: StreamProxyService,
    @Inject(LeaseSchedulerService) private readonly scheduler: LeaseSchedulerService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  private announce(group: readonly ResourceRow[], heldByUser: boolean): void {
    for (const r of group) this.realtime.publish("resources", { type: "resource.control_changed", resourceId: r.id, heldByUser });
  }

  private async target(ownerId: string, resourceId: string): Promise<{ resource: ResourceRow; group: ResourceRow[] }> {
    const resource = (await this.db.select().from(resources).where(and(eq(resources.id, resourceId), eq(resources.ownerId, ownerId), isNull(resources.deletedAt))).limit(1))[0];
    if (!resource) throw notFound("Resource");
    if (resource.originKind !== "environment" || !resource.originId || (resource.type !== "desktop" && resource.type !== "browser")) {
      throw new NexusError("VALIDATION_FAILED", "Only the desktop or browser of an environment can be taken over", { status: 422 });
    }
    const group = await this.db.select().from(resources).where(and(eq(resources.originKind, "environment"), eq(resources.originId, resource.originId), inArray(resources.type, ["desktop", "browser"]), isNull(resources.deletedAt)));
    return { resource, group };
  }

  async take(ownerId: string, resourceId: string): Promise<{ leaseId: string }> {
    const { resource, group } = await this.target(ownerId, resourceId);
    if (resource.status !== "available") throw new NexusError("RESOURCE_UNAVAILABLE", "The environment is not running", { status: 409 });
    const leaseId = await this.events.run(async (ctx) => {
      const now = new Date();
      let mine: string | undefined;
      for (const r of [...group].sort((a, b) => a.id.localeCompare(b.id))) {
        const open = (await ctx.tx.select().from(resourceLeases).where(and(eq(resourceLeases.resourceId, r.id), isNull(resourceLeases.releasedAt))).for("update").limit(1))[0];
        if (open?.holderKind === "user_control") {
          if (r.id === resource.id) mine = open.id;
          continue;
        }
        if (open) {
          // Displace the execution; its lease row is closed at exactly the instant control starts so it can be restored.
          await ctx.tx.update(resourceLeases).set({ releasedAt: now }).where(eq(resourceLeases.id, open.id));
          if (open.executionId) {
            const exec = await this.lifecycle.lock(ctx.tx, open.executionId);
            await ctx.emit(exec.id, { type: "resource.control_taken", actor: "user", resourceId: r.id, payload: { resourceId: r.id } });
            if (exec.state === "running") await this.lifecycle.setActivity(ctx, exec, "held_by_user", "platform");
          }
        }
        const id = uuidv7();
        await ctx.tx.insert(resourceLeases).values({ id, resourceId: r.id, holderKind: "user_control", acquiredAt: now });
        if (r.id === resource.id) mine = id;
      }
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "resource.control_taken", targetKind: "resource", targetId: resource.id, outcome: "success" }, ctx.tx);
      return mine as string;
    });
    this.announce(group, true);
    return { leaseId };
  }

  async release(ownerId: string, resourceId: string): Promise<void> {
    const { resource, group } = await this.target(ownerId, resourceId);
    const ids = group.map((g) => g.id);
    await this.events.run(async (ctx) => {
      const mine = await ctx.tx.select().from(resourceLeases).where(and(inArray(resourceLeases.resourceId, ids), eq(resourceLeases.holderKind, "user_control"), isNull(resourceLeases.releasedAt))).for("update");
      if (mine.length === 0) return;
      const now = new Date();
      await ctx.tx.update(resourceLeases).set({ releasedAt: now }).where(inArray(resourceLeases.id, mine.map((m) => m.id)));
      for (const lease of mine) {
        // The lease the user displaced was closed at the instant this one was acquired.
        const displaced = (await ctx.tx.select().from(resourceLeases).where(and(eq(resourceLeases.resourceId, lease.resourceId), eq(resourceLeases.holderKind, "execution"), eq(resourceLeases.releasedAt, lease.acquiredAt))).limit(1))[0];
        if (!displaced?.executionId) continue;
        const exec = (await ctx.tx.select().from(executions).where(eq(executions.id, displaced.executionId)).for("no key update").limit(1))[0];
        if (!exec || TERMINAL.includes(exec.state)) continue;
        await ctx.tx.insert(resourceLeases).values({ id: uuidv7(), resourceId: lease.resourceId, holderKind: "execution", executionId: exec.id });
        await ctx.emit(exec.id, { type: "resource.control_returned", actor: "user", resourceId: lease.resourceId, payload: { resourceId: lease.resourceId } });
        if (exec.activity === "held_by_user") await this.lifecycle.setActivity(ctx, exec, exec.state === "running" ? "thinking" : "idle", "platform");
      }
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "resource.control_returned", targetKind: "resource", targetId: resource.id, outcome: "success" }, ctx.tx);
      ctx.afterCommit(() => {
        void this.scheduler.resumeHeldFor(ids).catch(() => undefined);
        void this.scheduler.tick().catch(() => undefined);
      });
    });
    this.announce(group, false);
    if (resource.originId) await this.stream.endControl(ownerId, resource.originId);
  }
}
