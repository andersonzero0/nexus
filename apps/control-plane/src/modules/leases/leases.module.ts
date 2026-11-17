import { Module } from "@nestjs/common";
import { EnvironmentsModule } from "../environments/environments.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { LeaseSchedulerService } from "./lease-scheduler.service.js";

/** Scheduling side of leases (admission, promotion, wait limit). `LeasesService` itself lives in the executions core. */
@Module({ imports: [ExecutionsCoreModule, EnvironmentsModule], providers: [LeaseSchedulerService], exports: [LeaseSchedulerService] })
export class LeasesModule {}
