import { Module } from "@nestjs/common";
import { StreamProxyModule } from "../environments/stream-proxy/stream-proxy.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { LeasesModule } from "../leases/leases.module.js";
import { ControlController } from "./control.controller.js";
import { ControlService } from "./control.service.js";

/** Kept apart from `ResourcesModule`: it depends on the stream proxy, which depends on environments (which use resources). */
@Module({ imports: [ExecutionsCoreModule, StreamProxyModule, LeasesModule], controllers: [ControlController], providers: [ControlService] })
export class ControlModule {}
