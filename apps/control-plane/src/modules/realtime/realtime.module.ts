import { Global, Module } from "@nestjs/common";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { BackfillService } from "./backfill.service.js";
import { CONVERSATION_EVENT_SOURCE, EXECUTION_EVENT_SOURCE, PgConversationEventSource, PgExecutionEventSource } from "./event-source.js";
import { RealtimeService } from "./realtime.service.js";

@Global()
@Module({
  providers: [
    { provide: EXECUTION_EVENT_SOURCE, inject: [DATABASE], useFactory: (db: Database) => new PgExecutionEventSource(db) },
    { provide: CONVERSATION_EVENT_SOURCE, inject: [DATABASE], useFactory: (db: Database) => new PgConversationEventSource(db) },
    BackfillService,
    RealtimeService,
  ],
  exports: [RealtimeService, BackfillService, EXECUTION_EVENT_SOURCE, CONVERSATION_EVENT_SOURCE],
})
export class RealtimeModule {}
