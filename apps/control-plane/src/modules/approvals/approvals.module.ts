import { Inject, Module, type OnModuleInit } from "@nestjs/common";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { GatewayModule } from "../gateway/gateway.module.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { registerApprovalsTopic } from "../realtime/topics/approvals.topic.js";
import { ApprovalPoliciesService } from "./approval-policies.service.js";
import { ApprovalViewService } from "./approval-view.service.js";
import { ApprovalsController } from "./approvals.controller.js";
import { ApprovalsCoreModule } from "./approvals-core.module.js";
import { ContinuationService } from "./continuation.service.js";
import { ApprovalExpiryJob } from "./expiry.job.js";

@Module({
  imports: [ExecutionsCoreModule, GatewayModule, ApprovalsCoreModule],
  controllers: [ApprovalsController],
  providers: [ContinuationService, ApprovalPoliciesService, ApprovalExpiryJob],
  exports: [ContinuationService, ApprovalExpiryJob],
})
export class ApprovalsModule implements OnModuleInit {
  constructor(
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(ApprovalViewService) private readonly view: ApprovalViewService,
  ) {}

  onModuleInit(): void {
    registerApprovalsTopic(this.realtime, this.view);
  }
}
