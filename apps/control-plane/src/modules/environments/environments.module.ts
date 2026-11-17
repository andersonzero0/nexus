import { Module } from "@nestjs/common";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { ResourcesModule } from "../resources/resources.module.js";
import { EnvironmentsRealtimeService } from "./environments-realtime.service.js";
import { EnvironmentSyncService } from "./environment-sync.service.js";
import { EnvironmentsController } from "./environments.controller.js";
import { ENV_RUNTIME, EnvironmentsService } from "./environments.service.js";
import { runtimeClientFromDataDir } from "./runtime.client.js";

@Module({
  imports: [ResourcesModule],
  controllers: [EnvironmentsController],
  providers: [
    { provide: ENV_RUNTIME, inject: [CONFIG], useFactory: (c: NexusConfig) => runtimeClientFromDataDir(c.dataDir) },
    EnvironmentsService,
    EnvironmentSyncService,
    EnvironmentsRealtimeService,
  ],
  exports: [EnvironmentsService, ENV_RUNTIME],
})
export class EnvironmentsModule {}
