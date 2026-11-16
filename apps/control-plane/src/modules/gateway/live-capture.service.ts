import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { environments, resources } from "../../infra/db/schema/index.js";
import type { AdapterContext, CapturedImage, ResourceRecord } from "../adapters/adapter.js";
import type { AdapterRegistry } from "../adapters/adapter.js";
import { EnvironmentsService } from "../environments/environments.service.js";
import { ADAPTER_REGISTRY } from "./gateway.service.js";

const CACHE_MS = 500;

/** Monitor fallback (FR-046): a screenshot of a running environment's desktop, for when the live stream is unavailable. */
@Injectable()
export class LiveCaptureService {
  private readonly recent = new Map<string, { at: number; image: Promise<CapturedImage> }>();

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ADAPTER_REGISTRY) private readonly adapters: AdapterRegistry,
    @Inject(EnvironmentsService) private readonly environments: EnvironmentsService,
  ) {}

  private get ctx(): AdapterContext {
    return { environments: { endpointsFor: (id) => this.environments.endpointsFor(id), agentToken: (id) => this.environments.agentToken(id) } };
  }

  /** At most one capture per environment per 500 ms: concurrent pollers share it, so polling cannot overload the desktop. */
  async desktopScreenshot(ownerId: string, environmentId: string): Promise<CapturedImage> {
    const env = (await this.db.select({ status: environments.status }).from(environments).where(and(eq(environments.id, environmentId), eq(environments.ownerId, ownerId))).limit(1))[0];
    if (!env) throw notFound("Environment");
    if (env.status !== "running") throw new NexusError("RESOURCE_UNAVAILABLE", "Environment is not running", { status: 409 });
    const desk = (await this.db.select().from(resources).where(and(eq(resources.originKind, "environment"), eq(resources.originId, environmentId), eq(resources.type, "desktop"), isNull(resources.deletedAt))).limit(1))[0];
    const adapter = this.adapters.forType("desktop");
    if (!desk || !adapter?.capture) throw new NexusError("RESOURCE_UNAVAILABLE", "This environment has no desktop to capture", { status: 409 });
    const cached = this.recent.get(environmentId);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.image;
    const record: ResourceRecord = { id: desk.id, type: "desktop", name: desk.name, ownerId, environmentId, config: desk.config };
    const image = adapter.capture(this.ctx, record);
    this.recent.set(environmentId, { at: Date.now(), image });
    image.catch(() => { this.recent.delete(environmentId); });
    try {
      return await image;
    } catch {
      throw new NexusError("RESOURCE_UNAVAILABLE", "The desktop could not be captured", { status: 502 });
    }
  }
}
