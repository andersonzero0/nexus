import { Inject, Injectable } from "@nestjs/common";
import type { ExecutionSubmit, ExecutionSubmitted } from "@nexus/contracts";
import { EventWriterService } from "./event-writer.service.js";
import { SubmissionCore } from "./submission-core.js";

@Injectable()
export class ExecutionsService {
  constructor(
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(SubmissionCore) private readonly core: SubmissionCore,
  ) {}

  /** `POST /agents/:id/executions` (FR-012, FR-015): validate → persist `queued` → enqueue → `202` immediately. */
  async submit(ownerId: string, agentId: string, body: ExecutionSubmit): Promise<ExecutionSubmitted> {
    const validated = await this.core.validate(ownerId, agentId, { resourceScope: body.resourceScope });
    const id = await this.events.run((ctx) => this.core.insertExecution(ctx, validated, { task: body.task, leaseMode: "upfront" }));
    await this.core.admitOrFail(id);
    return { executionId: id, state: "queued" };
  }
}
