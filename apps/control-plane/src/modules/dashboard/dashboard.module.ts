import { Module } from "@nestjs/common";
import { ApprovalsCoreModule } from "../approvals/approvals-core.module.js";
import { DashboardController } from "./dashboard.controller.js";
import { DashboardService } from "./dashboard.service.js";

@Module({ imports: [ApprovalsCoreModule], controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
