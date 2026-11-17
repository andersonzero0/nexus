import { Inject, Injectable } from "@nestjs/common";
import { EnvironmentPatchSchema, type Environment, type EnvironmentDeleteResult, type EnvironmentPatch, type EnvEndpoints } from "@nexus/contracts";
import { eq } from "drizzle-orm";
import { NexusError } from "../../common/errors.js";
import { isUniqueViolation } from "../../common/pg-errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { environments, permissionGrants } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";
import { LeasesService } from "../leases/leases.service.js";
import { RevocationService } from "../permissions/revocation.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { ResourcesService } from "../resources/resources.service.js";
import { ConfirmService } from "./confirm.service.js";
import { ResourceLossService } from "./event-sync.service.js";
import { ENV_RUNTIME, EnvironmentsService, failureReason } from "./environments.service.js";
import type { RuntimeClient } from "./runtime.client.js";

const invalidState = (id: string, from: string, action: string): NexusError => new NexusError("INVALID_TRANSITION", `Environment cannot ${action} while ${from}`, { context: { environmentId: id, from } });
const TRANSITIONAL = new Set(["creating", "starting", "stopping", "restarting", "deleting"]);

/**
 * User-driven lifecycle beyond create/start (T201/T202): stop, restart, edit and delete with the confirmation flow for
 * work in progress. State changes themselves go through `EnvironmentsService.move`, so resource availability and the
 * execution notifications stay in one place. Agents are never modified here (SC-014): only the environment's own
 * resources and the grants on them.
 */
@Injectable()
export class EnvironmentLifecycleService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ENV_RUNTIME) private readonly runtime: RuntimeClient,
    @Inject(EnvironmentsService) private readonly environments: EnvironmentsService,
    @Inject(ConfirmService) private readonly confirm: ConfirmService,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(LeasesService) private readonly leases: LeasesService,
    @Inject(RevocationService) private readonly revocation: RevocationService,
    @Inject(ResourceLossService) private readonly loss: ResourceLossService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  private async guard(ownerId: string, action: "environment.stop" | "environment.restart" | "environment.delete", env: { id: string; name: string }, token: string | undefined): Promise<{ confirmed: boolean; executionIds: string[] }> {
    const affected = await this.resources.affectedByEnvironment(env.id);
    this.confirm.require(ownerId, action, { kind: "environment", id: env.id, name: env.name }, affected, token);
    return { confirmed: affected.executions.length > 0, executionIds: affected.executions.map((e) => e.id) };
  }

  // ---- stop / restart ---------------------------------------------------------------------------------------------

  async stop(ownerId: string, id: string, token: string | undefined): Promise<Environment> {
    const { row } = await this.environments.rowFor(ownerId, id);
    if (row.status !== "running") throw invalidState(id, row.status, "stop");
    const g = await this.guard(ownerId, "environment.stop", row, token);
    return this.environments.stop(ownerId, id, g.confirmed ? { confirmed: true, affectedExecutions: g.executionIds } : undefined);
  }

  async restart(ownerId: string, id: string, token: string | undefined): Promise<Environment> {
    const { row, template } = await this.environments.rowFor(ownerId, id);
    if (row.status !== "running") throw invalidState(id, row.status, "restart");
    const g = await this.guard(ownerId, "environment.restart", row, token);
    const moved = await this.environments.move(id, ["running"], "restarting", null);
    if (!moved) throw invalidState(id, "changing", "restart");
    await this.audit.record({ actorKind: "user", actorId: ownerId, action: "environment.restarted", targetKind: "environment", targetId: id, outcome: "success", details: g.confirmed ? { confirmed: true, affectedExecutions: g.executionIds } : {} });
    this.environments.background(async () => {
      try {
        let eps: EnvEndpoints;
        if (moved.paramsPending) {
          // New CPU/memory/resolution only exist in a new container: stop, replace it, start it.
          await this.runtime.stop(id);
          await this.environments.applyPendingParams(moved, template);
          eps = await this.runtime.start(id);
        } else {
          eps = await this.runtime.restart(id);
        }
        this.environments.setEndpoints(id, eps);
        await this.environments.move(id, ["restarting"], "running", null, { lastStartedAt: new Date() });
      } catch (e) {
        this.environments.setEndpoints(id, undefined);
        await this.environments.move(id, ["restarting"], "failed", failureReason(e));
      }
    });
    return this.environments.toDto(moved, template.key);
  }

  // ---- edit ---------------------------------------------------------------------------------------------------------

  /** `name` applies at once; CPU/memory/resolution are validated now and applied on the next start (FR-024). */
  async patch(ownerId: string, id: string, raw: EnvironmentPatch): Promise<Environment> {
    const body = EnvironmentPatchSchema.parse(raw);
    const { row, template } = await this.environments.rowFor(ownerId, id);
    if (TRANSITIONAL.has(row.status)) throw invalidState(id, row.status, "be edited");
    const cpuCores = body.cpuCores ?? Number(row.cpuCores);
    const memoryMb = body.memoryMb ?? row.memoryMb;
    const resolution = body.resolution ?? row.resolution ?? undefined;
    this.environments.validateParams(template.manifest, { cpuCores, memoryMb, resolution });
    const changedParams =
      cpuCores !== Number(row.cpuCores) || memoryMb !== row.memoryMb || (body.resolution !== undefined && (body.resolution.width !== row.resolution?.width || body.resolution.height !== row.resolution.height));
    const set: Partial<typeof environments.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) set.name = body.name;
    if (changedParams) {
      set.cpuCores = String(cpuCores);
      set.memoryMb = memoryMb;
      if (resolution) set.resolution = resolution;
      // A container that does not exist yet is created with the new values anyway.
      if (row.containerId) set.paramsPending = true;
    }
    let updated: typeof row;
    try {
      updated = await this.db.transaction(async (tx) => {
        const rows = await tx.update(environments).set(set).where(eq(environments.id, id)).returning();
        const r = rows[0];
        if (!r) throw new NexusError("NOT_FOUND", "Environment not found");
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "environment.updated", targetKind: "environment", targetId: id, outcome: "success", details: { ...(body.name !== undefined ? { name: body.name } : {}), ...(changedParams ? { cpuCores, memoryMb, resolution: resolution ?? null, appliedOn: "next_start" } : {}) } }, tx);
        return r;
      });
    } catch (e) {
      if (isUniqueViolation(e, "environments_owner_name_uq")) throw new NexusError("VALIDATION_FAILED", "An environment with this name already exists", { status: 409, issues: [{ path: ["name"], message: "already in use" }] });
      throw e;
    }
    this.environments.notify(updated);
    return this.environments.toDto(updated, template.key);
  }

  // ---- delete -------------------------------------------------------------------------------------------------------

  /**
   * Deletes the environment: its resources disappear, grants on them are revoked (the agents stay, SC-014), executions
   * using them are told, and the container, network and volume are removed. Answers once the database side is done;
   * the runtime removal finishes in the background (and is retried if the runtime is down).
   */
  async remove(ownerId: string, id: string, token: string | undefined): Promise<EnvironmentDeleteResult> {
    const { row } = await this.environments.rowFor(ownerId, id);
    if (row.status !== "running" && row.status !== "stopped" && row.status !== "failed") throw invalidState(id, row.status, "be deleted");
    const g = await this.guard(ownerId, "environment.delete", row, token);
    const losing = (await this.resources.affectedByEnvironment(id)).agents;
    const moved = await this.environments.move(id, ["running", "stopped", "failed"], "deleting", null, {}, async (ctx, updated, prevStatus) => {
      const resourceIds = await this.resources.softDeleteForEnvironment(ctx.tx, id);
      // A running environment's executions were told by `move`; for a stopped one the loss is told now (they hold scope on it).
      if (prevStatus !== "running") await this.loss.onResourcesLost(ctx, { environmentId: id, resourceIds, reason: "The environment was deleted" });
      await this.leases.releaseForResources(ctx, resourceIds);
      for (const grant of await this.resources.activeGrantsOn(ctx.tx, resourceIds)) {
        await ctx.tx.update(permissionGrants).set({ revokedAt: new Date(), revokedBy: "user" }).where(eq(permissionGrants.id, grant.id));
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "grant.revoked", targetKind: "grant", targetId: grant.id, outcome: "success", details: { reason: "environment deleted", environmentId: id, agentId: grant.agentId, resourceId: grant.resourceId, capabilities: grant.capabilities } }, ctx.tx);
        await this.revocation.propagate(ctx, { id: grant.id, agentId: grant.agentId, resourceId: grant.resourceId, toolId: grant.toolId });
      }
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "environment.deleted", targetKind: "environment", targetId: id, outcome: "success", details: { name: updated.name, agentsLosingAccess: losing.map((a) => a.id), ...(g.confirmed ? { confirmed: true, affectedExecutions: g.executionIds } : {}) } }, ctx.tx);
      ctx.afterCommit(() => {
        for (const rid of resourceIds) this.realtime.publish("resources", { type: "resource.removed", resourceId: rid });
      });
    });
    if (!moved) throw invalidState(id, "changing", "be deleted");
    this.environments.background(() => this.environments.finishDelete(id));
    return { agentsLosingAccess: losing };
  }
}
