import { Module } from "@nestjs/common";
import { AgentStatusService } from "./agent-status.service.js";
import { ToolResolutionService } from "./tool-resolution.service.js";

/** DB-only agent logic (status, tool resolution), split out so providers, agents and executions share it without cycles. */
@Module({ providers: [AgentStatusService, ToolResolutionService], exports: [AgentStatusService, ToolResolutionService] })
export class AgentsCoreModule {}
