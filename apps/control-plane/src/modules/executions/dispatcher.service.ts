import { Inject, Injectable, Optional } from "@nestjs/common";
import { executionJobId, type ExecutionJob } from "@nexus/contracts";
import type { Queue } from "bullmq";
import { EXECUTIONS_QUEUE } from "../../infra/queue/queue.module.js";

/** Enqueues `start` / `continue` jobs (runtime-gateway §1). Job data carries no secrets and no task text. */
@Injectable()
export class DispatcherService {
  constructor(@Optional() @Inject(EXECUTIONS_QUEUE) private readonly queue: Queue | undefined) {}

  get available(): boolean {
    return this.queue !== undefined;
  }

  /** `nonce` makes the job id unique when the same transcript version is continued more than once (hold → resume cycles). */
  async enqueue(kind: ExecutionJob["kind"], executionId: string, transcriptVersion: number, nonce?: string): Promise<void> {
    if (!this.queue) throw new Error("job queue is not available");
    const job: ExecutionJob = { kind, executionId, enqueuedAt: new Date().toISOString() };
    await this.queue.add(kind, job, { jobId: nonce ? `${executionJobId(executionId, kind, transcriptVersion)}-${nonce}` : executionJobId(executionId, kind, transcriptVersion), attempts: 1, removeOnComplete: 1000, removeOnFail: 5000 });
  }
}
