import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { PromptTestsService } from "./prompt-tests.service.js";

const SWEEP_EVERY_MS = 30_000;

/** Fails stuck prompt tests and deletes expired ones (spec 004, R18). */
@Injectable()
export class PromptTestsSweeper implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private readonly logger = new Logger("PromptTestsSweeper");

  constructor(@Inject(PromptTestsService) private readonly tests: PromptTestsService) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      this.tests.sweep().catch((e: unknown) => { this.logger.warn(`sweep failed: ${e instanceof Error ? e.message : "unknown"}`); });
    }, SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
