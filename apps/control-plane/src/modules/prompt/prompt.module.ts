import { Global, Module } from "@nestjs/common";
import { AgentsCoreModule } from "../agents/agents-core.module.js";
import { IntegrationsModule } from "../integrations/integrations.module.js";
import { ProvidersModule } from "../providers/providers.module.js";
import { MemoryModule } from "../memory/memory.module.js";
import { ResourcesModule } from "../resources/resources.module.js";
import { SettingsModule } from "../settings/settings.module.js";
import { PromptAssemblyService } from "./prompt-assembly.service.js";
import { BasePromptsController } from "./base-prompts.controller.js";
import { DryRunAuthorizer } from "./dry-run-authorizer.js";
import { PromptTestsController } from "./prompt-tests.controller.js";
import { PromptTestsService } from "./prompt-tests.service.js";
import { PromptTestsSweeper } from "./prompt-tests.sweeper.js";
import { PreviewController } from "./preview.controller.js";
import { PromptPreviewService } from "./prompt-preview.service.js";
import { PromptSettingsController } from "./prompt-settings.controller.js";
import { PromptSettingsService } from "./prompt-settings.service.js";
import { PromptFramesRepository } from "./prompt-frames.repository.js";
import { RunPromptController } from "./run-prompt.controller.js";
import { PromptContextService } from "./prompt-context.service.js";
import { RunPromptRepository } from "./run-prompt.repository.js";

/**
 * Spec 004: layered prompt assembly. Global so the claim (executions) and the gateway can inject the assembly service and the
 * run-prompt repository without importing this module (layer rule: they may import only those two files).
 * It never imports gateway, adapters or executions.
 */
@Global()
@Module({
  imports: [AgentsCoreModule, ProvidersModule, SettingsModule, MemoryModule, ResourcesModule, IntegrationsModule],
  controllers: [RunPromptController, PromptSettingsController, BasePromptsController, PreviewController, PromptTestsController],
  providers: [RunPromptRepository, PromptFramesRepository, PromptContextService, PromptAssemblyService, PromptSettingsService, PromptPreviewService, DryRunAuthorizer, PromptTestsService, PromptTestsSweeper],
  exports: [RunPromptRepository, PromptAssemblyService, PromptContextService, PromptSettingsService, PromptPreviewService, PromptTestsService],
})
export class PromptModule {}
