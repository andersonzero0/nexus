import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { ConfirmQuerySchema, EnvironmentCreateBodySchema, EnvironmentPatchSchema, type ConfirmQuery, type Environment, type EnvironmentCreateBody, type EnvironmentDeleteResult, type EnvironmentDetail, type EnvironmentLogs, type EnvironmentPatch, type EnvironmentStats, type EnvironmentSummary, type EnvironmentTemplate } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { EnvironmentsService } from "./environments.service.js";
import { EnvironmentLifecycleService } from "./lifecycle.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());
const CreatePipe = new ZodValidationPipe(EnvironmentCreateBodySchema);
const PatchPipe = new ZodValidationPipe(EnvironmentPatchSchema);
const ConfirmPipe = new ZodValidationPipe(ConfirmQuerySchema);
const LogsQueryPipe = new ZodValidationPipe(z.object({ tail: z.coerce.number().int().min(1).max(5000).default(500) }));

@Controller()
export class EnvironmentsController {
  constructor(
    @Inject(EnvironmentsService) private readonly environments: EnvironmentsService,
    @Inject(EnvironmentLifecycleService) private readonly lifecycle: EnvironmentLifecycleService,
  ) {}

  @Get("environment-templates")
  templates(): Promise<EnvironmentTemplate[]> {
    return this.environments.listTemplates();
  }

  @Post("environment-templates/:id/prepare")
  @HttpCode(202)
  prepare(@Param("id", IdPipe) id: string): Promise<EnvironmentTemplate> {
    return this.environments.prepareTemplate(id);
  }

  @Get("environments")
  list(@Req() req: AuthedRequest): Promise<EnvironmentSummary[]> {
    return this.environments.list(owner(req));
  }

  @Post("environments")
  @HttpCode(202)
  create(@Req() req: AuthedRequest, @Body(CreatePipe) body: EnvironmentCreateBody): Promise<Environment> {
    return this.environments.create(owner(req), body);
  }

  @Get("environments/:id")
  get(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<EnvironmentDetail> {
    return this.environments.get(owner(req), id);
  }

  @Post("environments/:id/start")
  @HttpCode(202)
  start(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<Environment> {
    return this.environments.start(owner(req), id);
  }

  /** `409 CONFIRMATION_REQUIRED` while executions use the environment; repeat with `?confirmToken=` (FR-026). */
  @Post("environments/:id/stop")
  @HttpCode(202)
  stop(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(ConfirmPipe) q: ConfirmQuery): Promise<Environment> {
    return this.lifecycle.stop(owner(req), id, q.confirmToken);
  }

  @Post("environments/:id/restart")
  @HttpCode(202)
  restart(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(ConfirmPipe) q: ConfirmQuery): Promise<Environment> {
    return this.lifecycle.restart(owner(req), id, q.confirmToken);
  }

  @Patch("environments/:id")
  patch(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(PatchPipe) body: EnvironmentPatch): Promise<Environment> {
    return this.lifecycle.patch(owner(req), id, body);
  }

  @Delete("environments/:id")
  @HttpCode(202)
  remove(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(ConfirmPipe) q: ConfirmQuery): Promise<EnvironmentDeleteResult> {
    return this.lifecycle.remove(owner(req), id, q.confirmToken);
  }

  @Get("environments/:id/stats")
  stats(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<EnvironmentStats> {
    return this.environments.stats(owner(req), id);
  }

  @Get("environments/:id/logs")
  async logs(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(LogsQueryPipe) q: { tail: number }): Promise<EnvironmentLogs> {
    return { lines: await this.environments.logs(owner(req), id, q.tail) };
  }
}
