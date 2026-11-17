import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { GrantCreateSchema, GrantListQuerySchema, GrantPatchSchema, type Grant, type GrantCreate, type GrantListQuery, type GrantPatch } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { PermissionsService } from "./permissions.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

/** `/grants` — the user's session only. There is deliberately no agent-reachable route to this (FR-037). */
@Controller("grants")
export class PermissionsController {
  constructor(@Inject(PermissionsService) private readonly permissions: PermissionsService) {}

  @Get()
  list(@Req() req: AuthedRequest, @Query(new ZodValidationPipe(GrantListQuerySchema)) q: GrantListQuery): Promise<Grant[]> {
    return this.permissions.list(owner(req), q);
  }

  @Post()
  @HttpCode(201)
  create(@Req() req: AuthedRequest, @Body(new ZodValidationPipe(GrantCreateSchema)) body: GrantCreate): Promise<Grant> {
    return this.permissions.create(owner(req), body);
  }

  @Patch(":id")
  patch(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(GrantPatchSchema)) body: GrantPatch): Promise<Grant> {
    return this.permissions.patch(owner(req), id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  async revoke(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<void> {
    await this.permissions.revoke(owner(req), id);
  }
}
