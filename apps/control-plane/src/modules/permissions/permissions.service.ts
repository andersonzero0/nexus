import { Inject, Injectable } from "@nestjs/common";
import type { Grant, GrantCreate, GrantListQuery, GrantPatch, GrantRestrictions, ResourceType, ValidationIssue } from "@nexus/contracts";
import { uuidv7, validateGrantCapabilities, validateGrantRestrictions, type RuleIssue } from "@nexus/domain";
import { and, asc, eq, isNull, isNotNull } from "drizzle-orm";
import { NexusError, notFound, validationFailed } from "../../common/errors.js";
import { isUniqueViolation } from "../../common/pg-errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agents, permissionGrants, resources, tools } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";
import { EventWriterService } from "../executions/event-writer.service.js";
import { RevocationService } from "./revocation.service.js";

type Row = typeof permissionGrants.$inferSelect;

const toGrant = (r: Row): Grant => ({
  id: r.id,
  agentId: r.agentId,
  targetKind: r.targetKind as Grant["targetKind"],
  resourceId: r.resourceId,
  toolId: r.toolId,
  capabilities: r.capabilities,
  restrictions: r.restrictions,
  grantedAt: r.grantedAt.toISOString(),
  revokedAt: r.revokedAt?.toISOString() ?? null,
});

/** `capabilities[0]` → `["capabilities", 0]` */
const toIssue = (i: RuleIssue): ValidationIssue => ({ path: [...i.path.matchAll(/[^.[\]]+/g)].map((m) => (/^\d+$/.test(m[0]) ? Number(m[0]) : m[0])), message: i.message });

const DUPLICATE = "The agent already has an active grant on this target; change it with PATCH /grants/:id";

interface Target {
  readonly resourceType: ResourceType | null;
  readonly resource: { type: ResourceType; capabilities: readonly string[] } | null;
}

/**
 * Grants (T170, FR-034..FR-037). Only the signed-in user reaches this (session auth; nothing here is on the internal
 * API). Capability changes are revoke + new grant so the audit trail is complete; every change is audited in the same
 * transaction as the state change.
 */
@Injectable()
export class PermissionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RevocationService) private readonly revocation: RevocationService,
  ) {}

  async list(ownerId: string, q: GrantListQuery): Promise<Grant[]> {
    const conds = [eq(permissionGrants.ownerId, ownerId)];
    if (q.agentId) conds.push(eq(permissionGrants.agentId, q.agentId));
    if (q.resourceId) conds.push(eq(permissionGrants.resourceId, q.resourceId));
    if (q.toolId) conds.push(eq(permissionGrants.toolId, q.toolId));
    if (q.active === "true") conds.push(isNull(permissionGrants.revokedAt));
    if (q.active === "false") conds.push(isNotNull(permissionGrants.revokedAt));
    const rows = await this.db.select().from(permissionGrants).where(and(...conds)).orderBy(asc(permissionGrants.grantedAt), asc(permissionGrants.id));
    return rows.map(toGrant);
  }

  async create(ownerId: string, body: GrantCreate): Promise<Grant> {
    const agent = (await this.db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, body.agentId), eq(agents.ownerId, ownerId), isNull(agents.deletedAt))).limit(1))[0];
    if (!agent) throw notFound("Agent");
    const target = await this.resolveTarget(ownerId, body.targetKind, body.resourceId, body.toolId);
    this.validate(target, body.capabilities, body.restrictions ?? {});

    const id = uuidv7();
    try {
      return await this.events.run(async (ctx) => {
        const clash = await this.activeFor(ctx.tx, body.agentId, body.resourceId, body.toolId);
        if (clash) throw new NexusError("VERSION_CONFLICT", DUPLICATE);
        const [row] = await ctx.tx
          .insert(permissionGrants)
          .values({ id, ownerId, agentId: body.agentId, targetKind: body.targetKind, resourceId: body.resourceId ?? null, toolId: body.toolId ?? null, capabilities: [...body.capabilities], restrictions: body.restrictions ?? {} })
          .returning();
        if (!row) throw new Error("grant insert returned nothing");
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "grant.created", targetKind: "grant", targetId: id, outcome: "success", details: this.details(row) }, ctx.tx);
        this.revocation.announce(ctx, row.resourceId);
        return toGrant(row);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new NexusError("VERSION_CONFLICT", DUPLICATE);
      throw e;
    }
  }

  /** Revoke + new grant in one transaction; returns the new grant. Retained capabilities never see a gap. */
  async patch(ownerId: string, id: string, body: GrantPatch): Promise<Grant> {
    const old = await this.owned(ownerId, id);
    if (old.revokedAt) throw notFound("Grant");
    const target = await this.resolveTarget(ownerId, old.targetKind as Grant["targetKind"], old.resourceId ?? undefined, old.toolId ?? undefined);
    const capabilities = body.capabilities ?? old.capabilities;
    const restrictions = body.restrictions ?? (old.restrictions);
    this.validate(target, capabilities, restrictions);

    const newId = uuidv7();
    return this.events.run(async (ctx) => {
      const revoked = await ctx.tx
        .update(permissionGrants)
        .set({ revokedAt: new Date(), revokedBy: "user" })
        .where(and(eq(permissionGrants.id, id), isNull(permissionGrants.revokedAt)))
        .returning();
      if (revoked.length === 0) throw notFound("Grant");
      const [row] = await ctx.tx
        .insert(permissionGrants)
        .values({ id: newId, ownerId, agentId: old.agentId, targetKind: old.targetKind, resourceId: old.resourceId, toolId: old.toolId, capabilities: [...capabilities], restrictions })
        .returning();
      if (!row) throw new Error("grant insert returned nothing");
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "grant.revoked", targetKind: "grant", targetId: id, outcome: "success", details: { ...this.details(old), replacedBy: newId } }, ctx.tx);
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "grant.created", targetKind: "grant", targetId: newId, outcome: "success", details: { ...this.details(row), replaces: id } }, ctx.tx);
      this.revocation.announce(ctx, row.resourceId);
      return toGrant(row);
    });
  }

  /** `DELETE /grants/:id`: idempotent; effective for the next operation of every running execution (FR-036). */
  async revoke(ownerId: string, id: string): Promise<void> {
    const found = await this.owned(ownerId, id);
    if (found.revokedAt) return;
    await this.events.run(async (ctx) => {
      const [row] = await ctx.tx
        .update(permissionGrants)
        .set({ revokedAt: new Date(), revokedBy: "user" })
        .where(and(eq(permissionGrants.id, id), isNull(permissionGrants.revokedAt)))
        .returning();
      if (!row) return; // revoked concurrently
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "grant.revoked", targetKind: "grant", targetId: id, outcome: "success", details: this.details(row) }, ctx.tx);
      await this.revocation.propagate(ctx, row);
    });
  }

  // ---- helpers --------------------------------------------------------------------------------------------------

  private async owned(ownerId: string, id: string): Promise<Row> {
    const row = (await this.db.select().from(permissionGrants).where(and(eq(permissionGrants.id, id), eq(permissionGrants.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Grant");
    return row;
  }

  private async activeFor(tx: Database | Parameters<Parameters<Database["transaction"]>[0]>[0], agentId: string, resourceId: string | undefined | null, toolId: string | undefined | null): Promise<boolean> {
    const where = resourceId ? eq(permissionGrants.resourceId, resourceId) : toolId ? eq(permissionGrants.toolId, toolId) : undefined;
    if (!where) return false;
    const r = await tx.select({ id: permissionGrants.id }).from(permissionGrants).where(and(eq(permissionGrants.agentId, agentId), where, isNull(permissionGrants.revokedAt))).limit(1);
    return r.length > 0;
  }

  private async resolveTarget(ownerId: string, kind: Grant["targetKind"], resourceId: string | undefined, toolId: string | undefined): Promise<Target> {
    if (kind === "resource") {
      const r = (await this.db.select().from(resources).where(and(eq(resources.id, resourceId ?? ""), eq(resources.ownerId, ownerId), isNull(resources.deletedAt))).limit(1))[0];
      if (!r) throw notFound("Resource");
      return { resourceType: r.type as ResourceType, resource: { type: r.type as ResourceType, capabilities: r.capabilities } };
    }
    const t = (await this.db.select().from(tools).where(eq(tools.id, toolId ?? "")).limit(1))[0];
    if (t?.kind !== "mcp") throw notFound("Tool");
    return { resourceType: null, resource: null };
  }

  private validate(target: Target, capabilities: readonly string[], restrictions: GrantRestrictions): void {
    const issues = [...validateGrantCapabilities(target.resource, capabilities), ...validateGrantRestrictions(target.resourceType, restrictions)];
    if (issues.length > 0) throw validationFailed(issues.map(toIssue), "The grant is not valid");
  }

  private details(r: Row): Record<string, unknown> {
    return { agentId: r.agentId, targetKind: r.targetKind, resourceId: r.resourceId, toolId: r.toolId, capabilities: r.capabilities, restrictions: r.restrictions };
  }
}
