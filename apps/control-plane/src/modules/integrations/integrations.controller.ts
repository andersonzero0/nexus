import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import {
  IntegrationCreateSchema,
  IntegrationPatchSchema,
  IntegrationToolPatchSchema,
  type Integration,
  type IntegrationCreate,
  type IntegrationDetail,
  type IntegrationPatch,
  type IntegrationRevokeResult,
  type IntegrationTool,
  type IntegrationToolPatch,
} from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { IntegrationsService } from "./integrations.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

/** `/integrations` (US9, FR-057..FR-059). Only the signed-in user can call these; no agent-reachable route can. */
@Controller("integrations")
export class IntegrationsController {
  constructor(@Inject(IntegrationsService) private readonly integrations: IntegrationsService) {}

  @Get()
  list(@Req() req: AuthedRequest): Promise<Integration[]> {
    return this.integrations.list(owner(req));
  }

  @Post()
  create(@Req() req: AuthedRequest, @Body(new ZodValidationPipe(IntegrationCreateSchema)) body: IntegrationCreate): Promise<IntegrationDetail> {
    return this.integrations.create(owner(req), body);
  }

  @Get(":id")
  get(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<IntegrationDetail> {
    return this.integrations.get(owner(req), id);
  }

  @Patch(":id")
  patch(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(IntegrationPatchSchema)) body: IntegrationPatch): Promise<IntegrationDetail> {
    return this.integrations.patch(owner(req), id, body);
  }

  @Post(":id/refresh")
  refresh(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<IntegrationDetail> {
    return this.integrations.refresh(owner(req), id);
  }

  @Patch(":id/tools/:toolId")
  patchTool(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("toolId", IdPipe) toolId: string, @Body(new ZodValidationPipe(IntegrationToolPatchSchema)) body: IntegrationToolPatch): Promise<IntegrationTool> {
    return this.integrations.patchTool(owner(req), id, toolId, body);
  }

  @Delete(":id")
  remove(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<IntegrationRevokeResult> {
    return this.integrations.remove(owner(req), id);
  }
}
