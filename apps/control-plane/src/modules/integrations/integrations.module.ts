import { Module } from "@nestjs/common";
import { EnvironmentsModule } from "../environments/environments.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { PermissionsModule } from "../permissions/permissions.module.js";
import { ResourcesModule } from "../resources/resources.module.js";
import { IntegrationsSyncService } from "./integrations-sync.service.js";
import { IntegrationsController } from "./integrations.controller.js";
import { IntegrationsService } from "./integrations.service.js";
import { McpSessionsModule } from "./mcp-sessions.module.js";

@Module({
  imports: [McpSessionsModule, ResourcesModule, EnvironmentsModule, ExecutionsCoreModule, PermissionsModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, IntegrationsSyncService],
  exports: [IntegrationsService],
})
export class IntegrationsModule {}
