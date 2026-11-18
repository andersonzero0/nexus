import { Module } from "@nestjs/common";
import { EnvironmentsModule } from "../environments/environments.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { PermissionsModule } from "../permissions/permissions.module.js";
import { ResourcesModule } from "../resources/resources.module.js";
import { HostBridgeModule } from "./host-bridge.module.js";
import { HostSyncService } from "./host-sync.service.js";
import { HostController } from "./host.controller.js";
import { HostService } from "./host.service.js";

@Module({
  imports: [HostBridgeModule, ResourcesModule, EnvironmentsModule, ExecutionsCoreModule, PermissionsModule],
  controllers: [HostController],
  providers: [HostService, HostSyncService],
})
export class HostModule {}
