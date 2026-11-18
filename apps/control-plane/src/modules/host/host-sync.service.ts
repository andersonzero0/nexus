import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { resources } from "../../infra/db/schema/index.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { ResourcesService } from "../resources/resources.service.js";
import { HostBridgeService } from "./host-bridge.service.js";

const INTERVAL_MS = 5000;

/**
 * Keeps host resources honest: while the bridge holds what the user enabled they are `available`; when it cannot be
 * reached they are `disconnected` (calls are then held, never silently failed or run elsewhere), and a bridge that
 * restarted empty is refilled by the same sync.
 */
@Injectable()
export class HostSyncService implements OnModuleInit, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(HostBridgeService) private readonly bridge: HostBridgeService,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => { void this.tick(); }, INTERVAL_MS);
    this.timer.unref();
    void this.tick();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const enabled = await this.db.select({ id: resources.id }).from(resources).where(and(eq(resources.originKind, "host"), isNull(resources.deletedAt)));
      if (enabled.length === 0) return;
      let up = true;
      try {
        await this.bridge.sync();
      } catch {
        up = false;
      }
      const want = up ? "available" : "disconnected";
      const changed = await this.db
        .update(resources)
        .set({ status: want, updatedAt: new Date() })
        .where(and(inArray(resources.id, enabled.map((e) => e.id)), isNull(resources.deletedAt), ne(resources.status, want)))
        .returning({ id: resources.id });
      for (const c of changed) {
        const resource = await this.resources.summaryFor(c.id);
        if (resource) this.realtime.publish("resources", { type: "resource.changed", resource });
      }
    } catch {
      // a transient database error: the next tick retries
    } finally {
      this.running = false;
    }
  }
}
