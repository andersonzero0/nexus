import { Module } from "@nestjs/common";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { hostBridgeClientFromDataDir } from "./bridge.client.js";
import { HOST_BRIDGE, HostBridgeService } from "./host-bridge.service.js";

/** The bridge client and its sync logic, kept apart from `HostModule` so the gateway and health can use it without a cycle. */
@Module({
  providers: [{ provide: HOST_BRIDGE, inject: [CONFIG], useFactory: (c: NexusConfig) => hostBridgeClientFromDataDir(c.dataDir) }, HostBridgeService],
  exports: [HostBridgeService, HOST_BRIDGE],
})
export class HostBridgeModule {}
