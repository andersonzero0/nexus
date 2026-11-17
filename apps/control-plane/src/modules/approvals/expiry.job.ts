import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { and, isNotNull, lte, eq } from "drizzle-orm";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { approvalRequests } from "../../infra/db/schema/index.js";
import { ContinuationService } from "./continuation.service.js";

const TICK_MS = 1000;

/**
 * Approval expiry sweeper (T190). The deadline lives in the row (`expires_at`), so it survives restarts: a request that
 * expired while the platform was down is settled on the first tick after start. Expiry is ALWAYS a rejection (FR-043).
 */
@Injectable()
export class ApprovalExpiryJob implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<number> | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ContinuationService) private readonly continuation: ContinuationService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.sweep().catch(() => undefined);
    }, TICK_MS);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running?.catch(() => undefined);
  }

  /** Settles every pending request whose deadline has passed; returns how many. Safe to call concurrently. */
  sweep(): Promise<number> {
    this.running ??= this.run().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async run(): Promise<number> {
    const due = await this.db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(and(eq(approvalRequests.status, "pending"), isNotNull(approvalRequests.expiresAt), lte(approvalRequests.expiresAt, new Date())))
      .limit(100);
    let n = 0;
    for (const r of due) if (await this.continuation.expire(r.id).catch(() => false)) n++;
    return n;
  }
}
