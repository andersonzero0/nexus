import { Module } from "@nestjs/common";
import { AgentsCoreModule } from "../agents/agents-core.module.js";
import { AdapterRegistry } from "../adapters/adapter.js";
import { BrowserAdapter } from "../adapters/browser/browser.adapter.js";
import { DesktopAdapter } from "../adapters/desktop/desktop.adapter.js";
import { EnvironmentsModule } from "../environments/environments.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { AUTHORIZER } from "./authorizer.js";
import { MemoryModule } from "../memory/memory.module.js";
import { ADAPTER_REGISTRY, GatewayService } from "./gateway.service.js";
import { LiveCaptureService } from "./live-capture.service.js";
import { GrantsAuthorizer } from "./grants-authorizer.js";

/** US2 binds the grants-aware authorizer and the M1 adapters; US3 (T171) swaps in the full policy authorizer. */
@Module({
  imports: [ExecutionsCoreModule, AgentsCoreModule, MemoryModule, EnvironmentsModule],
  providers: [
    { provide: AUTHORIZER, useClass: GrantsAuthorizer },
    { provide: ADAPTER_REGISTRY, useFactory: () => new AdapterRegistry([new BrowserAdapter(), new DesktopAdapter()]) },
    GatewayService,
    LiveCaptureService,
  ],
  exports: [GatewayService, AUTHORIZER, ADAPTER_REGISTRY, LiveCaptureService],
})
export class GatewayModule {}
