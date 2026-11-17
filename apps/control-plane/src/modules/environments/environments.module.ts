import { Module } from "@nestjs/common";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { PermissionsModule } from "../permissions/permissions.module.js";
import { ResourcesModule } from "../resources/resources.module.js";
import { ConfirmService } from "./confirm.service.js";
import { ResourceLossService } from "./event-sync.service.js";
import { EnvironmentsRealtimeService } from "./environments-realtime.service.js";
import { EnvironmentSyncService } from "./environment-sync.service.js";
import { EnvironmentsController } from "./environments.controller.js";
import { ENV_RUNTIME, EnvironmentsService } from "./environments.service.js";
import { EnvironmentLifecycleService } from "./lifecycle.service.js";
import { runtimeClientFromDataDir } from "./runtime.client.js";

@Module({
  imports: [ResourcesModule, ExecutionsCoreModule, PermissionsModule],
  controllers: [EnvironmentsController],
  providers: [
    { provide: ENV_RUNTIME, inject: [CONFIG], useFactory: (c: NexusConfig) => runtimeClientFromDataDir(c.dataDir) },
    ConfirmService,
    ResourceLossService,
    EnvironmentsService,
    EnvironmentLifecycleService,
    EnvironmentSyncService,
    EnvironmentsRealtimeService,
  ],
  exports: [EnvironmentsService, EnvironmentLifecycleService, ConfirmService, ResourceLossService, ENV_RUNTIME],
})
export class EnvironmentsModule {}
