import { Module } from "@nestjs/common";
import { EnvironmentsModule } from "../environments/environments.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { PermissionsModule } from "../permissions/permissions.module.js";
import { ManualResourcesController } from "./manual.controller.js";
import { ManualResourcesService } from "./manual.service.js";
import { ResourcesModule } from "./resources.module.js";

/** Kept apart from `ResourcesModule`: it needs confirmation, revocation and loss handling, which depend on resources. */
@Module({ imports: [ResourcesModule, EnvironmentsModule, ExecutionsCoreModule, PermissionsModule], controllers: [ManualResourcesController], providers: [ManualResourcesService] })
export class ManualResourcesModule {}
