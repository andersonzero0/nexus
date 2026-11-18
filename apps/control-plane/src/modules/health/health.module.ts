import { Module } from "@nestjs/common";
import { HostBridgeModule } from "../host/host-bridge.module.js";
import { HostBridgeService } from "../host/host-bridge.service.js";
import { HEALTH_PROBES, HealthController, type HealthProbes } from "./health.controller.js";

/** `hostBridge`: `disabled` until the user enables a host capability, then `up` / `down` (contracts/rest-api.md `/health`). */
@Module({
  imports: [HostBridgeModule],
  controllers: [HealthController],
  providers: [{ provide: HEALTH_PROBES, inject: [HostBridgeService], useFactory: (host: HostBridgeService): HealthProbes => ({ hostBridge: () => host.probe() }) }],
})
export class HealthModule {}
