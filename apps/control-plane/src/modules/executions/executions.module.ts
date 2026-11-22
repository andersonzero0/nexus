import { Module, type OnModuleInit, Inject } from "@nestjs/common";
import { ApprovalsCoreModule } from "../approvals/approvals-core.module.js";
import { AgentsCoreModule } from "../agents/agents-core.module.js";
import { LeasesModule } from "../leases/leases.module.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { registerExecutionsTopic } from "../realtime/topics/executions.topic.js";
import { ExecutionsCoreModule } from "./executions-core.module.js";
import { ExecutionsController } from "./executions.controller.js";
import { ExecutionsQueryService } from "./executions-query.service.js";
import { ExecutionsService } from "./executions.service.js";
import { DeleteExecutionService } from "./delete.service.js";
import { RetentionService } from "./retention.service.js";
import { SubmissionCore } from "./submission-core.js";

@Module({
  imports: [ExecutionsCoreModule, AgentsCoreModule, LeasesModule, ApprovalsCoreModule],
  controllers: [ExecutionsController],
  providers: [ExecutionsService, ExecutionsQueryService, DeleteExecutionService, RetentionService, SubmissionCore],
  exports: [ExecutionsService, ExecutionsQueryService, RetentionService, SubmissionCore, DeleteExecutionService],
})
export class ExecutionsModule implements OnModuleInit {
  constructor(
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(ExecutionsQueryService) private readonly queries: ExecutionsQueryService,
  ) {}

  onModuleInit(): void {
    registerExecutionsTopic(this.realtime, this.queries);
  }
}
