import { Module } from "@nestjs/common";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { AgentsController } from "./agents.controller.js";
import { AgentsCoreModule } from "./agents-core.module.js";
import { AgentsService } from "./agents.service.js";

@Module({ imports: [AgentsCoreModule, ExecutionsCoreModule], controllers: [AgentsController], providers: [AgentsService], exports: [AgentsService] })
export class AgentsModule {}
