import { Module } from "@nestjs/common";
import { AgentsCoreModule } from "../agents/agents-core.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { AUTHORIZER, GlobalToolsAuthorizer } from "./authorizer.js";
import { MemoryModule } from "../memory/memory.module.js";
import { GatewayService } from "./gateway.service.js";

/** US1 binds the global-tools-only authorizer; US3 swaps this provider for the grants-based one. */
@Module({
  imports: [ExecutionsCoreModule, AgentsCoreModule, MemoryModule],
  providers: [{ provide: AUTHORIZER, useClass: GlobalToolsAuthorizer }, GatewayService],
  exports: [GatewayService, AUTHORIZER],
})
export class GatewayModule {}
