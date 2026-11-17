import { Module } from "@nestjs/common";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { ResourcesModule } from "../resources/resources.module.js";
import { PermissionsController } from "./permissions.controller.js";
import { PermissionsService } from "./permissions.service.js";
import { RevocationService } from "./revocation.service.js";

@Module({
  imports: [ExecutionsCoreModule, ResourcesModule],
  controllers: [PermissionsController],
  providers: [PermissionsService, RevocationService],
  exports: [PermissionsService, RevocationService],
})
export class PermissionsModule {}
