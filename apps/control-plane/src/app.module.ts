import { type DynamicModule, Global, Module, type OnApplicationShutdown, Inject } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { OriginCsrfGuard } from "./common/origin-csrf.guard.js";
import { ProblemJsonFilter } from "./common/problem-json.filter.js";
import { CONFIG, type NexusConfig } from "./infra/config/config.js";
import { BLOB_STORE, FilesystemBlobStore } from "./infra/blob/blob-store.js";
import { CRYPTO, CryptoService } from "./infra/crypto/crypto.service.js";
import { DATABASE, PG_POOL, createDatabase, type Database } from "./infra/db/client.js";
import { QueueModule } from "./infra/queue/queue.module.js";
import { RedactionModule } from "./infra/redaction/redaction.module.js";
import { AuditModule } from "./modules/audit/audit.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { SessionGuard } from "./modules/auth/session.guard.js";
import { HealthModule } from "./modules/health/health.module.js";
import { RealtimeModule } from "./modules/realtime/realtime.module.js";
import { SettingsModule } from "./modules/settings/settings.module.js";
import { AgentsModule } from "./modules/agents/agents.module.js";
import { ExecutionsModule } from "./modules/executions/executions.module.js";
import { ConversationsModule } from "./modules/conversations/conversations.module.js";
import { HistoryModule } from "./modules/history/history.module.js";
import { GatewayModule } from "./modules/gateway/gateway.module.js";
import { InternalApiModule } from "./modules/internal-api/internal-api.module.js";
import { OpenApiModule } from "./modules/openapi/openapi.module.js";
import { ProvidersModule } from "./modules/providers/providers.module.js";
import { MemoryModule } from "./modules/memory/memory.module.js";
import { EnvironmentsModule } from "./modules/environments/environments.module.js";
import { StreamProxyModule } from "./modules/environments/stream-proxy/stream-proxy.module.js";
import { ControlModule } from "./modules/resources/control.module.js";
import { ManualResourcesModule } from "./modules/resources/manual.module.js";
import { CapturesModule } from "./modules/captures/captures.module.js";
import { ResourcesModule } from "./modules/resources/resources.module.js";
import { ApprovalsModule } from "./modules/approvals/approvals.module.js";
import { PermissionsModule } from "./modules/permissions/permissions.module.js";
import { DashboardModule } from "./modules/dashboard/dashboard.module.js";
import { HostModule } from "./modules/host/host.module.js";
import { IntegrationsModule } from "./modules/integrations/integrations.module.js";
import { ToolsModule } from "./modules/tools/tools.module.js";
import { PromptModule } from "./modules/prompt/prompt.module.js";
import { QualityModule } from "./modules/quality/quality.module.js";
import type { Pool } from "pg";

export { CRYPTO };

@Global()
@Module({})
class InfraModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  static forRoot(config: NexusConfig): DynamicModule {
    const { db, pool } = createDatabase(config.databaseUrl);
    return {
      module: InfraModule,
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: DATABASE, useValue: db },
        { provide: PG_POOL, useValue: pool },
        { provide: CRYPTO, useFactory: () => new CryptoService(config.dataDir) },
        { provide: BLOB_STORE, inject: [DATABASE], useFactory: (d: Database) => new FilesystemBlobStore(config.dataDir, d) },
      ],
      exports: [CONFIG, DATABASE, PG_POOL, CRYPTO, BLOB_STORE],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

export interface AppOptions {
  /** Tests that do not need Redis can disable the queue (health then reports redis `down`). */
  readonly queue?: boolean;
}

@Module({})
export class AppModule {
  static forRoot(config: NexusConfig, options: AppOptions = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [
        InfraModule.forRoot(config),
        ...(options.queue === false ? [] : [QueueModule]),
        RedactionModule,
        AuditModule,
        AuthModule,
        SettingsModule,
        HealthModule,
        RealtimeModule,
        ProvidersModule,
        ToolsModule,
        AgentsModule,
        MemoryModule,
        ResourcesModule,
        PermissionsModule,
        ApprovalsModule,
        EnvironmentsModule,
        CapturesModule,
        StreamProxyModule,
        ControlModule,
        ManualResourcesModule,
        HostModule,
        IntegrationsModule,
        ExecutionsModule,
        ConversationsModule,
        HistoryModule,
        DashboardModule,
        PromptModule,
        QualityModule,
        GatewayModule,
        InternalApiModule,
        OpenApiModule,
      ],
      providers: [
        // Order matters: origin/CSRF first, then session.
        { provide: APP_GUARD, useClass: OriginCsrfGuard },
        { provide: APP_GUARD, useExisting: SessionGuard },
        { provide: APP_FILTER, useClass: ProblemJsonFilter },
      ],
    };
  }
}
