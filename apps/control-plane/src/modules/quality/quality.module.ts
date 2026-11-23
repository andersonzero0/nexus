import { Module } from "@nestjs/common";
import { AgentsModule } from "../agents/agents.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { QualityController } from "./quality.controller.js";
import { QualityService } from "./quality.service.js";

/** Spec 004: owner labels and quality aggregates. Fills the terminal-hook registry; executions and agents never import it. */
@Module({ imports: [ExecutionsCoreModule, AgentsModule], controllers: [QualityController], providers: [QualityService], exports: [QualityService] })
export class QualityModule {}
