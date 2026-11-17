import { Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, sql } from "drizzle-orm";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { executions, tools } from "../../infra/db/schema/index.js";
import type { TxContext } from "../executions/event-writer.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { ResourcesService } from "../resources/resources.service.js";

/** Executions that can still make tool calls (a revocation must be visible in their timeline). */
const LIVE_STATES = ["queued", "initializing", "running", "waiting_for_approval", "paused"] as const;

export interface RevokedGrant {
  readonly id: string;
  readonly agentId: string;
  readonly resourceId: string | null;
  readonly toolId: string | null;
}

/**
 * Revocation propagation (T172, FR-036, SC-007). The authoritative effect is that the gateway re-reads grants on EVERY
 * call (never cached), so the very next operation of a running execution is denied; this service makes it visible:
 * a `grant.revoked` event lands in every live execution of the agent that could use the grant — in the same transaction
 * as the revocation — and the `resources` topic gets the resource's new agent count after commit.
 */
@Injectable()
export class RevocationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  /** Call inside the revoking transaction. Returns the executions that were told. */
  async propagate(ctx: TxContext, grant: RevokedGrant): Promise<string[]> {
    const toolKey = grant.toolId ? (await ctx.tx.select({ key: tools.key }).from(tools).where(eq(tools.id, grant.toolId)).limit(1))[0]?.key : undefined;
    const touching = await ctx.tx
      .select({ id: executions.id })
      .from(executions)
      .where(
        and(
          eq(executions.agentId, grant.agentId),
          inArray(executions.state, [...LIVE_STATES]),
          // a resource grant reaches executions whose scope names the resource; a tool grant reaches all of the agent's
          grant.resourceId ? sql`${executions.resourceScope} @> ${JSON.stringify([grant.resourceId])}::jsonb` : undefined,
        ),
      );
    for (const e of touching) {
      await ctx.emit(e.id, {
        type: "grant.revoked",
        actor: "user",
        ...(grant.resourceId ? { resourceId: grant.resourceId } : {}),
        payload: { grantId: grant.id, ...(grant.resourceId ? { resourceId: grant.resourceId } : {}), ...(toolKey ? { toolKey } : {}) },
      });
    }
    this.announce(ctx, grant.resourceId);
    return touching.map((e) => e.id);
  }

  /** Publishes the resource's refreshed summary (agent count) once the change is committed. */
  announce(ctx: TxContext, resourceId: string | null): void {
    if (!resourceId) return;
    ctx.afterCommit(() => {
      void this.resources.summaryFor(resourceId).then((resource) => {
        if (resource) this.realtime.publish("resources", { type: "resource.changed", resource });
      });
    });
  }
}
