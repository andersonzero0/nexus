import { Module } from "@nestjs/common";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { LeaseSchedulerService } from "./lease-scheduler.service.js";

/** Scheduling side of leases (admission, promotion, wait limit). `LeasesService` itself lives in the executions core. */
@Module({ imports: [ExecutionsCoreModule], providers: [LeaseSchedulerService], exports: [LeaseSchedulerService] })
export class LeasesModule {}
