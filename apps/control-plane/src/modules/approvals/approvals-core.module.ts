import { Module } from "@nestjs/common";
import { ApprovalViewService } from "./approval-view.service.js";

/** DTO reads + `approvals` topic publishing; no dependency on the gateway so the gateway can use it. */
@Module({ providers: [ApprovalViewService], exports: [ApprovalViewService] })
export class ApprovalsCoreModule {}
