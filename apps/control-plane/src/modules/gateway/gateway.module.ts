import { Module } from "@nestjs/common";
import { ApprovalsCoreModule } from "../approvals/approvals-core.module.js";
import { AgentsCoreModule } from "../agents/agents-core.module.js";
import { AdapterRegistry } from "../adapters/adapter.js";
import { BrowserAdapter } from "../adapters/browser/browser.adapter.js";
import { DesktopAdapter } from "../adapters/desktop/desktop.adapter.js";
import { EnvFsAdapter } from "../adapters/env-fs/env-fs.adapter.js";
import { HostFsAdapter } from "../adapters/host-fs/host-fs.adapter.js";
import { HostTerminalAdapter } from "../adapters/host-terminal/host-terminal.adapter.js";
import { McpAdapter } from "../adapters/mcp/mcp.adapter.js";
import { EnvTerminalAdapter } from "../adapters/env-terminal/env-terminal.adapter.js";
import { EnvironmentsModule } from "../environments/environments.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { HostBridgeModule } from "../host/host-bridge.module.js";
import { McpSessionsModule } from "../integrations/mcp-sessions.module.js";
import { AUTHORIZER } from "./authorizer.js";
import { MemoryModule } from "../memory/memory.module.js";
import { ApprovalFlow } from "./approval-flow.js";
import { ADAPTER_REGISTRY, GatewayService } from "./gateway.service.js";
import { LiveCaptureService } from "./live-capture.service.js";
import { DomainAuthorizer } from "./domain-authorizer.js";

/** The domain-backed authorizer (T171) and the resource adapters (browser, desktop, environment fs/terminal, host folder/terminal). */
@Module({
  imports: [ExecutionsCoreModule, AgentsCoreModule, MemoryModule, EnvironmentsModule, ApprovalsCoreModule, HostBridgeModule, McpSessionsModule],
  providers: [
    { provide: AUTHORIZER, useClass: DomainAuthorizer },
    { provide: ADAPTER_REGISTRY, useFactory: () => new AdapterRegistry([new BrowserAdapter(), new DesktopAdapter(), new EnvFsAdapter(), new EnvTerminalAdapter(), new HostFsAdapter(), new HostTerminalAdapter(), new McpAdapter()]) },
    ApprovalFlow,
    GatewayService,
    LiveCaptureService,
  ],
  exports: [GatewayService, ApprovalFlow, AUTHORIZER, ADAPTER_REGISTRY, LiveCaptureService],
})
export class GatewayModule {}
