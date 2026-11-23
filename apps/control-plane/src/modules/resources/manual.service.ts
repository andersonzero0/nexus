import { Inject, Injectable } from "@nestjs/common";
import { USAGE_NOTE_MAX, capabilitiesForType, type ManualResourceCreate, type ManualResourceDeleteResult, type ResourcePatch, type ResourceSummary } from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { and, eq, isNull } from "drizzle-orm";
import { NexusError, notFound, validationFailed } from "../../common/errors.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { environments, permissionGrants, resources } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";
import { ConfirmService } from "../environments/confirm.service.js";
import { ResourceLossService } from "../environments/event-sync.service.js";
import { EventWriterService } from "../executions/event-writer.service.js";
import { LeasesService } from "../leases/leases.service.js";
import { RevocationService } from "../permissions/revocation.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { ResourcesService } from "./resources.service.js";

type EnvRow = typeof environments.$inferSelect;

/**
 * Manual resource registration (T207, FR-030): extra `terminal` / `filesystem` access to one of the user's own
 * environments. It follows that environment's state (available only while it runs) and disappears with it; nothing
 * else about the environment changes. Environment-exposed resources are managed by their environment, not here.
 */
@Injectable()
export class ManualResourcesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(ConfirmService) private readonly confirm: ConfirmService,
    @Inject(LeasesService) private readonly leases: LeasesService,
    @Inject(RevocationService) private readonly revocation: RevocationService,
    @Inject(ResourceLossService) private readonly loss: ResourceLossService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
  ) {}

  private async environmentOf(ownerId: string, config: Record<string, unknown> | undefined): Promise<EnvRow> {
    const id = config?.["environmentId"];
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw validationFailed([{ path: ["config", "environmentId"], message: "the id of one of your environments is required" }]);
    const env = (await this.db.select().from(environments).where(and(eq(environments.id, id), eq(environments.ownerId, ownerId))).limit(1))[0];
    if (!env || env.status === "deleting") throw validationFailed([{ path: ["config", "environmentId"], message: "no such environment" }]);
    return env;
  }

  private publish(id: string): void {
    void this.resources.summaryFor(id).then((resource) => {
      if (resource) this.realtime.publish("resources", { type: "resource.changed", resource });
    });
  }

  async create(ownerId: string, body: ManualResourceCreate): Promise<ResourceSummary> {
    const env = await this.environmentOf(ownerId, body.config);
    const allowed = capabilitiesForType(body.type).map((c) => c.key);
    const capabilities = body.capabilities ?? allowed;
    const bad = capabilities.filter((c) => !allowed.includes(c));
    if (capabilities.length === 0 || bad.length > 0) {
      throw validationFailed([{ path: ["capabilities"], message: bad.length > 0 ? `not capabilities of a ${body.type}: ${bad.join(", ")}` : "at least one capability is required" }]);
    }
    const id = uuidv7();
    await this.db.transaction(async (tx) => {
      await tx.insert(resources).values({
        id,
        ownerId,
        type: body.type,
        originKind: "manual",
        originId: env.id,
        name: body.name,
        status: env.status === "running" ? "available" : "unavailable",
        exclusive: false,
        capabilities: [...new Set(capabilities)],
        config: { environmentId: env.id },
      });
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "resource.registered", targetKind: "resource", targetId: id, outcome: "success", details: { type: body.type, name: body.name, environmentId: env.id, capabilities } }, tx);
    });
    const summary = await this.resources.summaryFor(id);
    if (!summary) throw new Error("resource vanished after creation");
    this.realtime.publish("resources", { type: "resource.changed", resource: summary });
    return summary;
  }

  private async load(ownerId: string, id: string): Promise<typeof resources.$inferSelect> {
    const row = (await this.db.select().from(resources).where(and(eq(resources.id, id), eq(resources.ownerId, ownerId), isNull(resources.deletedAt))).limit(1))[0];
    if (!row) throw notFound("Resource");
    return row;
  }

  async patch(ownerId: string, id: string, body: ResourcePatch): Promise<ResourceSummary> {
    const row = await this.load(ownerId, id);
    const set: Partial<typeof resources.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) set.name = body.name;
    if (body.config !== undefined) {
      if (row.originKind !== "manual") throw new NexusError("VALIDATION_FAILED", "Only manual resources can be reconfigured", { status: 422 });
      const env = await this.environmentOf(ownerId, body.config);
      set.originId = env.id;
      set.config = { environmentId: env.id };
      set.status = env.status === "running" ? "available" : "unavailable";
    }
    // spec 004 (FR-024): the owner's "when to use" note; empty clears it, the model sees it on the card, so it is redacted before storage
    let noteChanged = false;
    if (body.usageNote !== undefined) {
      const note = body.usageNote === null ? "" : this.redaction.redact(body.usageNote.trim());
      if (note.length > USAGE_NOTE_MAX) throw new NexusError("NOTE_TOO_LONG", `A note can have at most ${String(USAGE_NOTE_MAX)} characters`, { context: { max: USAGE_NOTE_MAX } });
      set.usageNote = note === "" ? null : note;
      noteChanged = (set.usageNote ?? null) !== row.usageNote;
    }
    await this.db.transaction(async (tx) => {
      await tx.update(resources).set(set).where(eq(resources.id, id));
      if (noteChanged) await this.audit.record({ actorKind: "user", actorId: ownerId, action: "resource.usage_note_changed", targetKind: "resource", targetId: id, outcome: "success", details: { resourceId: id, cleared: set.usageNote === null } }, tx);
      if (body.name !== undefined || body.config !== undefined) await this.audit.record({ actorKind: "user", actorId: ownerId, action: "resource.updated", targetKind: "resource", targetId: id, outcome: "success", details: { ...(body.name !== undefined ? { name: body.name } : {}), ...(body.config !== undefined ? { environmentId: set.originId } : {}) } }, tx);
    });
    const summary = await this.resources.summaryFor(id);
    if (!summary) throw notFound("Resource");
    this.realtime.publish("resources", { type: "resource.changed", resource: summary });
    return summary;
  }

  /** Manual resources only. `409 CONFIRMATION_REQUIRED` while executions have it in scope. */
  async remove(ownerId: string, id: string, token: string | undefined): Promise<ManualResourceDeleteResult> {
    const row = await this.load(ownerId, id);
    if (row.originKind !== "manual") throw new NexusError("VALIDATION_FAILED", "Only manually registered resources can be deleted; an environment's resources go with the environment", { status: 422 });
    const affected = await this.resources.affectedByResource(id);
    this.confirm.require(ownerId, "resource.delete", { kind: "resource", id, name: row.name }, affected, token);
    await this.events.run(async (ctx) => {
      await ctx.tx.update(resources).set({ deletedAt: new Date(), status: "unavailable", updatedAt: new Date() }).where(and(eq(resources.id, id), isNull(resources.deletedAt)));
      await this.loss.onResourcesLost(ctx, { environmentId: row.originId ?? "", resourceIds: [id], reason: "The resource was deleted" });
      await this.leases.releaseForResources(ctx, [id]);
      for (const grant of await this.resources.activeGrantsOn(ctx.tx, [id])) {
        await ctx.tx.update(permissionGrants).set({ revokedAt: new Date(), revokedBy: "user" }).where(eq(permissionGrants.id, grant.id));
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "grant.revoked", targetKind: "grant", targetId: grant.id, outcome: "success", details: { reason: "resource deleted", resourceId: id, agentId: grant.agentId, capabilities: grant.capabilities } }, ctx.tx);
        await this.revocation.propagate(ctx, { id: grant.id, agentId: grant.agentId, resourceId: id, toolId: null });
      }
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "resource.deleted", targetKind: "resource", targetId: id, outcome: "success", details: { name: row.name, type: row.type, agentsLosingAccess: affected.agents.map((a) => a.id), ...(affected.executions.length > 0 ? { confirmed: true, affectedExecutions: affected.executions.map((e) => e.id) } : {}) } }, ctx.tx);
      ctx.afterCommit(() => {
        this.realtime.publish("resources", { type: "resource.removed", resourceId: id });
      });
    });
    return { agentsLosingAccess: affected.agents };
  }
}
