import { Module } from "@nestjs/common";
import { AgentsCoreModule } from "../agents/agents-core.module.js";
import { LeasesService } from "../leases/leases.service.js";
import { ProvidersModule } from "../providers/providers.module.js";
import { CancelService } from "./cancel.service.js";
import { DispatcherService } from "./dispatcher.service.js";
import { EventWriterService } from "./event-writer.service.js";
import { InFlightOperations } from "./in-flight.registry.js";
import { PauseService } from "./pause.service.js";
import { LifecycleService } from "./lifecycle.service.js";
import { RecoveryService } from "./recovery.service.js";
import { ReminderService } from "./reminder.service.js";

/** State, events, cancellation and dispatch: used by the public executions API, the gateway and the internal API. */
@Module({
  imports: [AgentsCoreModule, ProvidersModule],
  providers: [EventWriterService, LifecycleService, CancelService, PauseService, DispatcherService, LeasesService, InFlightOperations, RecoveryService, ReminderService],
  exports: [EventWriterService, LifecycleService, CancelService, PauseService, DispatcherService, LeasesService, InFlightOperations, RecoveryService, ReminderService],
})
export class ExecutionsCoreModule {}
