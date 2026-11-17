import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { RealtimeService } from "../realtime/realtime.service.js";
import { registerEnvironmentsTopic } from "../realtime/topics/environments.topic.js";
import { registerResourcesTopic } from "../realtime/topics/resources.topic.js";
import { ResourcesService } from "../resources/resources.service.js";
import { EnvironmentsService } from "./environments.service.js";

const UTILIZATION_EVERY_MS = 5000;

/**
 * Single-tenant by design: the first release has exactly one local user (`/auth/setup` only works while no user exists),
 * and the `executions` topic is global in the same way. Snapshots and deltas are therefore not owner-filtered. Before a
 * second user can exist, the realtime layer needs the subscriber's owner on `Connection` and owner-scoped publishing.
 *
 * Publishes environment, template-image, resource and utilization changes on the `environments` / `resources` topics. */
@Injectable()
export class EnvironmentsRealtimeService implements OnApplicationBootstrap, OnApplicationShutdown {
  private offs: Array<() => void> = [];
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(EnvironmentsService) private readonly environments: EnvironmentsService,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
  ) {}

  onApplicationBootstrap(): void {
    registerEnvironmentsTopic(this.realtime, { list: () => this.environments.list(), listTemplates: () => this.environments.listTemplates() });
    registerResourcesTopic(this.realtime, { list: () => this.resources.list(undefined) });
    this.offs.push(
      this.environments.onChange((c) => {
        void (async () => {
          const summary = (await this.environments.list(c.ownerId)).find((e) => e.id === c.environmentId);
          if (summary) this.realtime.publish("environments", { type: "environment.changed", environment: summary });
          for (const r of await this.resources.summariesForEnvironment(c.environmentId)) this.realtime.publish("resources", { type: "resource.changed", resource: r });
        })().catch(() => undefined);
      }),
      this.environments.onRemoved((e) => {
        this.realtime.publish("environments", { type: "environment.removed", environmentId: e.environmentId });
      }),
      this.environments.onImageChange((c) => {
        this.realtime.publish("environments", { type: "template.image_progress", templateKey: c.templateKey, imageStatus: c.imageStatus, ...(c.line ? { line: c.line } : {}) });
      }),
    );
    // Utilization only costs anything while somebody is watching.
    this.timer = setInterval(() => {
      if (this.realtime.bus.subscriberCount("environments") === 0) return;
      void this.publishUtilization().catch(() => undefined);
    }, UTILIZATION_EVERY_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    for (const off of this.offs) off();
    if (this.timer) clearInterval(this.timer);
  }

  private async publishUtilization(): Promise<void> {
    for (const e of (await this.environments.list()).filter((x) => x.status === "running")) {
      const stats = await this.environments.statsFor(e.id).catch(() => null);
      if (stats) this.realtime.publish("environments", { type: "environment.utilization", environmentId: e.id, stats });
    }
  }
}
