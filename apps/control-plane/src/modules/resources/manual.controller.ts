import { Body, Controller, Delete, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { ConfirmQuerySchema, ManualResourceCreateSchema, ResourcePatchSchema, type ConfirmQuery, type ManualResourceCreate, type ManualResourceDeleteResult, type ResourcePatch, type ResourceSummary } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { ManualResourcesService } from "./manual.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

/** `POST/PATCH/DELETE /resources` (FR-030). Reads live in `ResourcesController`. */
@Controller("resources")
export class ManualResourcesController {
  constructor(@Inject(ManualResourcesService) private readonly manual: ManualResourcesService) {}

  @Post()
  create(@Req() req: AuthedRequest, @Body(new ZodValidationPipe(ManualResourceCreateSchema)) body: ManualResourceCreate): Promise<ResourceSummary> {
    return this.manual.create(owner(req), body);
  }

  @Patch(":id")
  patch(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(ResourcePatchSchema)) body: ResourcePatch): Promise<ResourceSummary> {
    return this.manual.patch(owner(req), id, body);
  }

  @Delete(":id")
  remove(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(new ZodValidationPipe(ConfirmQuerySchema)) q: ConfirmQuery): Promise<ManualResourceDeleteResult> {
    return this.manual.remove(owner(req), id, q.confirmToken);
  }
}
