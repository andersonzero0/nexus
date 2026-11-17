import { Inject, Injectable } from "@nestjs/common";
import { inArray } from "drizzle-orm";
import { executions } from "../../infra/db/schema/index.js";
import type { TxContext } from "../executions/event-writer.service.js";
import { InFlightOperations } from "../executions/in-flight.registry.js";

/** Executions that can still use resources (anything not terminal). */
const LIVE_STATES = ["queued", "initializing", "running", "waiting_for_approval", "paused"] as const;

export interface ResourceLoss {
  readonly environmentId: string;
  /** Resources that just stopped being available. */
  readonly resourceIds: readonly string[];
  /** Human-readable cause, shown in every affected execution's timeline. */
  readonly reason: string;
}

/**
 * Mid-execution resource loss (T204, spec edge case "environment stops or crashes mid-execution"). Called inside the
 * transaction that moves the environment out of `running`, so the state change and what executions are told about it
 * commit together:
 *  - every live execution that has one of the lost resources in scope gets a `resource.unavailable` event (never silent);
 *  - operations still running on those resources are aborted after commit, so their tool call fails with
 *    `RESOURCE_UNAVAILABLE` and the reason instead of hanging until a timeout;
 *  - the execution itself CONTINUES: its next call on the resource is `held` (and resumes if the environment comes back),
 *    or fails/denied if the resource is gone. Its exclusive lease is kept, so a queued execution cannot take the
 *    resource from under it while it waits.
 */
@Injectable()
export class ResourceLossService {
  constructor(@Inject(InFlightOperations) private readonly inFlight: InFlightOperations) {}

  /** Returns the ids of the executions that were told. */
  async onResourcesLost(ctx: TxContext, loss: ResourceLoss): Promise<string[]> {
    if (loss.resourceIds.length === 0) return [];
    const lost = new Set(loss.resourceIds);
    const live = await ctx.tx.select({ id: executions.id, scope: executions.resourceScope }).from(executions).where(inArray(executions.state, [...LIVE_STATES]));
    const told: string[] = [];
    for (const e of live) {
      const hit = e.scope.filter((id) => lost.has(id));
      if (hit.length === 0) continue;
      for (const resourceId of hit) {
        await ctx.emit(e.id, { type: "resource.unavailable", actor: "platform", resourceId, payload: { resourceId, reason: loss.reason } });
      }
      told.push(e.id);
    }
    ctx.afterCommit(() => {
      this.inFlight.abortResources(loss.resourceIds, loss.reason);
    });
    return told;
  }
}
