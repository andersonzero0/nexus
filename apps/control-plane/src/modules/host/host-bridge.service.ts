import { Inject, Injectable } from "@nestjs/common";
import { BridgeCapabilitySchema, type BridgeCapability } from "@nexus/contracts";
import { hostCapabilityRevision } from "@nexus/domain";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { resources } from "../../infra/db/schema/index.js";
import { HostBridgeClient, HostBridgeUnreachableError, type BridgeReply } from "./bridge.client.js";
import type { HostBridgePort, HostBridgeRequest } from "./host-bridge.port.js";

export const HOST_BRIDGE = Symbol("NEXUS_HOST_BRIDGE_CLIENT");

/**
 * The control plane's side of the host bridge (research R16): it owns WHAT is enabled (the `resources` rows with
 * `origin_kind = host`) and keeps the bridge's capability set equal to it. The bridge has no authority of its own, so a
 * restarted bridge starts empty and is refilled by the next sync; a revocation is pushed the moment it commits.
 */
@Injectable()
export class HostBridgeService implements HostBridgePort {
  /** Syncs are serialized so a stale snapshot can never overwrite a newer one. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(HOST_BRIDGE) private readonly client: HostBridgeClient,
  ) {}

  /** What the user enabled, as the bridge needs it. A row whose config no longer validates is left out (fail closed). */
  async desired(db: DbOrTx = this.db): Promise<BridgeCapability[]> {
    const rows = await db.select().from(resources).where(and(eq(resources.originKind, "host"), isNull(resources.deletedAt)));
    const out: BridgeCapability[] = [];
    for (const r of rows) {
      const parsed = BridgeCapabilitySchema.safeParse({ type: r.type, resourceId: r.id, config: r.config });
      if (parsed.success) out.push(parsed.data);
    }
    return out;
  }

  /** Pushes the enabled set when the bridge's revision differs. Throws `HostBridgeUnreachableError` when it cannot. */
  sync(): Promise<void> {
    const run = this.chain.then(async () => {
      const want = await this.desired();
      const health = await this.client.health();
      if (health.revision !== hostCapabilityRevision(want)) await this.client.putCapabilities(want);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** `disabled` = nothing enabled, so the bridge is not needed; `up` = reachable and in sync; `down` = enabled but unreachable. */
  async probe(): Promise<"up" | "down" | "disabled"> {
    const enabled = await this.desired();
    if (enabled.length === 0) return "disabled";
    try {
      await this.sync();
      return "up";
    } catch {
      return "down";
    }
  }

  async holds(resourceId: string): Promise<boolean> {
    try {
      await this.sync();
      return (await this.client.health()).capabilities.includes(resourceId);
    } catch {
      return false;
    }
  }

  /** One authorized operation: sync first (a restarted bridge is refilled), then forward. */
  async call(req: HostBridgeRequest): Promise<BridgeReply> {
    await this.sync();
    const path = req.kind === "fs" ? `/fs/${req.resourceId}/${req.action}` : `/terminal/${req.resourceId}/exec`;
    return this.client.request("POST", path, req.body, req.timeoutMs, req.signal);
  }
}

export { HostBridgeUnreachableError };
