import { Controller, Get, Inject, Optional } from "@nestjs/common";
import type { Health } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import { Public } from "../../common/public.decorator.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { REDIS_PUBLISHER } from "../../infra/queue/queue.module.js";

export const APP_VERSION = "0.0.0";

/** Reports env-runtime / host-bridge reachability once those modules register a probe. */
export const HEALTH_PROBES = Symbol("NEXUS_HEALTH_PROBES");
export interface HealthProbes {
  envRuntime?: () => Promise<boolean>;
  hostBridge?: () => Promise<"up" | "down" | "disabled">;
}

const withTimeout = async <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => { rej(new Error("timeout")); }, ms))]);

@Controller("health")
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Optional() @Inject(REDIS_PUBLISHER) private readonly redis?: Redis,
    @Optional() @Inject(HEALTH_PROBES) private readonly probes?: HealthProbes,
  ) {}

  @Public()
  @Get()
  async health(): Promise<Health> {
    const [db, redis, envRuntime, hostBridge] = await Promise.all([
      withTimeout(this.db.execute(sql`SELECT 1`), 2000).then(() => "up" as const, () => "down" as const),
      this.redis ? withTimeout(this.redis.ping(), 2000).then(() => "up" as const, () => "down" as const) : Promise.resolve("down" as const),
      this.probes?.envRuntime ? this.probes.envRuntime().then((ok) => (ok ? ("up" as const) : ("down" as const)), () => "down" as const) : Promise.resolve("unknown" as const),
      this.probes?.hostBridge ? this.probes.hostBridge().catch(() => "down" as const) : Promise.resolve(undefined),
    ]);
    const status = db === "down" || redis === "down" ? "down" : envRuntime === "down" ? "degraded" : "ok";
    return { status, version: APP_VERSION, components: { db, redis, envRuntime, ...(hostBridge ? { hostBridge } : {}) } };
  }
}
