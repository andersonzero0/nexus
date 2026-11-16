import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { ENV_RUNTIME, EnvironmentsService } from "./environments.service.js";
import type { RuntimeClient } from "./runtime.client.js";

/** Keeps environment/image state in step with the runtime's event stream (T145 "status sync from runtime events"). */
@Injectable()
export class EnvironmentSyncService implements OnApplicationBootstrap, OnApplicationShutdown {
  private off: (() => void) | undefined;

  constructor(
    @Inject(ENV_RUNTIME) private readonly runtime: RuntimeClient,
    @Inject(EnvironmentsService) private readonly environments: EnvironmentsService,
  ) {}

  onApplicationBootstrap(): void {
    this.off = this.runtime.subscribe(
      (e) => {
        void this.environments.handleRuntimeEvent(e).catch(() => undefined);
      },
      (state) => {
        if (state === "connected") void this.environments.reconcile().catch(() => undefined);
      },
    );
  }

  onApplicationShutdown(): void {
    this.off?.();
  }
}
