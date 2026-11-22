import { Module } from "@nestjs/common";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { RUNTIME_SERVICE_TOKEN, loadOrCreateRuntimeServiceToken } from "../../infra/runtime-token.js";
import { ConversationsModule } from "../conversations/conversations.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { GatewayModule } from "../gateway/gateway.module.js";
import { InternalApiServer } from "./internal-api.server.js";

@Module({
  imports: [ExecutionsCoreModule, GatewayModule, ConversationsModule],
  providers: [{ provide: RUNTIME_SERVICE_TOKEN, inject: [CONFIG], useFactory: (c: NexusConfig) => loadOrCreateRuntimeServiceToken(c.dataDir) }, InternalApiServer],
  exports: [InternalApiServer],
})
export class InternalApiModule {}
