import { Inject, Injectable } from "@nestjs/common";
import { uuidv7 } from "@nexus/domain";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { resourceLeases, resources } from "../../infra/db/schema/index.js";
import type { TxContext } from "../executions/event-writer.service.js";

export interface LeasedResource {
  readonly id: string;
  readonly name: string;
}

export type AcquireResult = { readonly ok: true; readonly acquired: readonly LeasedResource[] } | { readonly ok: false; readonly blocked: LeasedResource };

/**
 * Exclusive-resource leases (T147). Exclusivity is guaranteed by the partial unique index on
 * `resource_leases(resource_id) WHERE released_at IS NULL`; this service only turns a conflict into a result.
 * It has no dependency on the execution lifecycle so the lifecycle can release leases when it ends an execution.
 */
@Injectable()
export class LeasesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The exclusive, live resources among `scope`, ordered by id (a fixed order keeps concurrent acquirers deadlock-free). */
  async exclusiveInScope(db: DbOrTx, scope: readonly string[]): Promise<LeasedResource[]> {
    if (scope.length === 0) return [];
    return db
      .select({ id: resources.id, name: resources.name })
      .from(resources)
      .where(and(inArray(resources.id, [...scope]), eq(resources.exclusive, true), isNull(resources.deletedAt)))
      .orderBy(asc(resources.id));
  }

  /** All-or-nothing: either every exclusive resource in `scope` is leased to the execution, or none is. */
  async tryAcquire(ctx: TxContext, executionId: string, scope: readonly string[]): Promise<AcquireResult> {
    const wanted = await this.exclusiveInScope(ctx.tx, scope);
    const held = new Set((await ctx.tx.select({ resourceId: resourceLeases.resourceId }).from(resourceLeases).where(and(eq(resourceLeases.executionId, executionId), isNull(resourceLeases.releasedAt)))).map((r) => r.resourceId));
    const fresh: LeasedResource[] = [];
    for (const r of wanted) {
      if (held.has(r.id)) continue;
      const rows = await ctx.tx
        .insert(resourceLeases)
        .values({ id: uuidv7(), resourceId: r.id, holderKind: "execution", executionId })
        .onConflictDoNothing()
        .returning({ id: resourceLeases.id });
      if (rows.length === 0) {
        if (fresh.length > 0) await ctx.tx.delete(resourceLeases).where(and(eq(resourceLeases.executionId, executionId), isNull(resourceLeases.releasedAt), inArray(resourceLeases.resourceId, fresh.map((f) => f.id))));
        return { ok: false, blocked: r };
      }
      fresh.push(r);
    }
    for (const r of fresh) await ctx.emit(executionId, { type: "resource.acquired", actor: "platform", resourceId: r.id, payload: { resourceId: r.id, exclusive: true } });
    return { ok: true, acquired: fresh };
  }

  /** Releases every open lease of the execution; returns the resources freed (waiters are promoted after commit). */
  async release(ctx: TxContext, executionId: string): Promise<LeasedResource[]> {
    const freed = await ctx.tx
      .update(resourceLeases)
      .set({ releasedAt: new Date() })
      .where(and(eq(resourceLeases.executionId, executionId), isNull(resourceLeases.releasedAt)))
      .returning({ resourceId: resourceLeases.resourceId });
    if (freed.length === 0) return [];
    const named = await ctx.tx.select({ id: resources.id, name: resources.name }).from(resources).where(inArray(resources.id, freed.map((f) => f.resourceId)));
    for (const r of named) await ctx.emit(executionId, { type: "resource.released", actor: "platform", resourceId: r.id, payload: { resourceId: r.id, exclusive: true } });
    return named;
  }

  /** True when the execution holds a lease on every exclusive resource in its scope (a claim precondition). */
  async holdsAll(db: DbOrTx, executionId: string, scope: readonly string[]): Promise<boolean> {
    const wanted = await this.exclusiveInScope(db, scope);
    if (wanted.length === 0) return true;
    const held = await db.select({ resourceId: resourceLeases.resourceId }).from(resourceLeases).where(and(eq(resourceLeases.executionId, executionId), isNull(resourceLeases.releasedAt)));
    const have = new Set(held.map((h) => h.resourceId));
    return wanted.every((w) => have.has(w.id));
  }

  async holderOf(resourceId: string): Promise<{ holderKind: string; executionId: string | null } | undefined> {
    const row = (await this.db.select({ holderKind: resourceLeases.holderKind, executionId: resourceLeases.executionId }).from(resourceLeases).where(and(eq(resourceLeases.resourceId, resourceId), isNull(resourceLeases.releasedAt))).limit(1))[0];
    return row;
  }
}
