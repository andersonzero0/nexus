import { Inject, Injectable } from "@nestjs/common";
import type { ResourceDetail, ResourceStatus, ResourceSummary, TemplateManifest } from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { notFound } from "../../common/errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agents, permissionGrants, resourceLeases, resources } from "../../infra/db/schema/index.js";

type Row = typeof resources.$inferSelect;

export interface ResourceListFilter {
  readonly type?: ResourceSummary["type"] | undefined;
  readonly originKind?: ResourceSummary["originKind"] | undefined;
  readonly status?: ResourceStatus | undefined;
}

/** Milestones whose resources exist in this release (manifest `exposes[].milestone`). */
const ACTIVE_MILESTONES: ReadonlySet<string> = new Set(["M1"]);

const toSummary = (r: Row, agentCount: number): ResourceSummary => ({
  id: r.id,
  type: r.type as ResourceSummary["type"],
  originKind: r.originKind as ResourceSummary["originKind"],
  originId: r.originId,
  name: r.name,
  status: r.status as ResourceStatus,
  exclusive: r.exclusive,
  capabilities: r.capabilities,
  agentCount,
  createdAt: r.createdAt.toISOString(),
});

@Injectable()
export class ResourcesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * Registers the resources a template exposes for an environment on its first start (FR-025). Idempotent: a later
   * start only flips the existing rows back to `available`, so grants (which reference the rows) are retained.
   */
  async registerForEnvironment(tx: DbOrTx, env: { id: string; ownerId: string }, manifest: TemplateManifest): Promise<void> {
    const existing = await tx.select({ id: resources.id, type: resources.type }).from(resources).where(and(eq(resources.originKind, "environment"), eq(resources.originId, env.id), isNull(resources.deletedAt)));
    const have = new Set(existing.map((e) => e.type));
    const missing = manifest.exposes.filter((x) => ACTIVE_MILESTONES.has(x.milestone) && !have.has(x.type));
    if (missing.length > 0) {
      await tx.insert(resources).values(
        missing.map((x) => ({ id: uuidv7(), ownerId: env.ownerId, type: x.type, originKind: "environment", originId: env.id, name: x.name, status: "available", exclusive: x.exclusive, capabilities: x.capabilities })),
      );
    }
    await this.setEnvironmentStatus(tx, env.id, "available");
  }

  /** `running` → `available`; leaving `running` → `unavailable`. Grants are untouched. */
  async setEnvironmentStatus(tx: DbOrTx, environmentId: string, status: "available" | "unavailable"): Promise<string[]> {
    const rows = await tx
      .update(resources)
      .set({ status, updatedAt: new Date() })
      .where(and(eq(resources.originKind, "environment"), eq(resources.originId, environmentId), isNull(resources.deletedAt)))
      .returning({ id: resources.id });
    return rows.map((r) => r.id);
  }

  async idsForEnvironment(environmentId: string, db: DbOrTx = this.db): Promise<Array<{ id: string; type: string; name: string; status: string }>> {
    return db.select({ id: resources.id, type: resources.type, name: resources.name, status: resources.status }).from(resources).where(and(eq(resources.originKind, "environment"), eq(resources.originId, environmentId), isNull(resources.deletedAt))).orderBy(asc(resources.createdAt), asc(resources.id));
  }

  private async agentCounts(ids: string[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db
      .select({ resourceId: permissionGrants.resourceId, n: sql<number>`count(distinct ${permissionGrants.agentId})::int` })
      .from(permissionGrants)
      .innerJoin(agents, eq(agents.id, permissionGrants.agentId))
      .where(and(inArray(permissionGrants.resourceId, ids), isNull(permissionGrants.revokedAt), isNull(agents.deletedAt)))
      .groupBy(permissionGrants.resourceId);
    return new Map(rows.map((r) => [r.resourceId ?? "", r.n]));
  }

  /** `ownerId` undefined = every owner (realtime snapshots; the first release has exactly one user). */
  async list(ownerId: string | undefined, filter: ResourceListFilter = {}): Promise<ResourceSummary[]> {
    const conds = [isNull(resources.deletedAt)];
    if (ownerId !== undefined) conds.push(eq(resources.ownerId, ownerId));
    if (filter.type) conds.push(eq(resources.type, filter.type));
    if (filter.originKind) conds.push(eq(resources.originKind, filter.originKind));
    if (filter.status) conds.push(eq(resources.status, filter.status));
    const rows = await this.db.select().from(resources).where(and(...conds)).orderBy(asc(resources.createdAt), asc(resources.id));
    const counts = await this.agentCounts(rows.map((r) => r.id));
    return rows.map((r) => toSummary(r, counts.get(r.id) ?? 0));
  }

  /** One live resource as a registry summary (for `resource.changed` after a grant change); undefined when gone. */
  async summaryFor(id: string): Promise<ResourceSummary | undefined> {
    const row = (await this.db.select().from(resources).where(and(eq(resources.id, id), isNull(resources.deletedAt))).limit(1))[0];
    if (!row) return undefined;
    return toSummary(row, (await this.agentCounts([id])).get(id) ?? 0);
  }

  async summariesForEnvironment(environmentId: string): Promise<ResourceSummary[]> {
    const rows = await this.db.select().from(resources).where(and(eq(resources.originKind, "environment"), eq(resources.originId, environmentId), isNull(resources.deletedAt))).orderBy(asc(resources.createdAt), asc(resources.id));
    const counts = await this.agentCounts(rows.map((r) => r.id));
    return rows.map((r) => toSummary(r, counts.get(r.id) ?? 0));
  }

  async get(ownerId: string, id: string): Promise<ResourceDetail> {
    const row = (await this.db.select().from(resources).where(and(eq(resources.id, id), eq(resources.ownerId, ownerId), isNull(resources.deletedAt))).limit(1))[0];
    if (!row) throw notFound("Resource");
    const grants = await this.db
      .select({ grantId: permissionGrants.id, agentId: agents.id, agentName: agents.name, capabilities: permissionGrants.capabilities, restrictions: permissionGrants.restrictions })
      .from(permissionGrants)
      .innerJoin(agents, eq(agents.id, permissionGrants.agentId))
      .where(and(eq(permissionGrants.resourceId, id), isNull(permissionGrants.revokedAt), isNull(agents.deletedAt)))
      .orderBy(asc(agents.name), asc(agents.id));
    const held = (await this.db.select({ id: resourceLeases.id }).from(resourceLeases).where(and(eq(resourceLeases.resourceId, id), eq(resourceLeases.holderKind, "user_control"), isNull(resourceLeases.releasedAt))).limit(1))[0];
    return {
      ...toSummary(row, new Set(grants.map((g) => g.agentId)).size),
      config: row.config,
      agents: grants.map((g) => ({ grantId: g.grantId, agent: { id: g.agentId, name: g.agentName }, capabilities: g.capabilities, restrictions: Object.keys(g.restrictions).length > 0 ? g.restrictions : null })),
      heldByUser: held !== undefined,
    };
  }
}
