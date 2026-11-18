import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import { IntegrationsService } from "./integrations.service.js";

const INTERVAL_MS = 15_000;

/** Keeps integration statuses honest: a server that stops is `disconnected` within one tick, and one that returns is `connected` again. */
@Injectable()
export class IntegrationsSyncService implements OnModuleInit, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(@Inject(IntegrationsService) private readonly integrations: IntegrationsService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => { void this.tick(); }, INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.integrations.checkAll();
    } catch {
      // the next tick retries
    } finally {
      this.running = false;
    }
  }
}
