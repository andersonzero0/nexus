import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { EnvironmentCreateBodySchema, type Environment, type EnvironmentCreateBody, type EnvironmentDetail, type EnvironmentLogs, type EnvironmentStats, type EnvironmentSummary, type EnvironmentTemplate } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { EnvironmentsService } from "./environments.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());
const CreatePipe = new ZodValidationPipe(EnvironmentCreateBodySchema);
const LogsQueryPipe = new ZodValidationPipe(z.object({ tail: z.coerce.number().int().min(1).max(5000).default(500) }));

@Controller()
export class EnvironmentsController {
  constructor(@Inject(EnvironmentsService) private readonly environments: EnvironmentsService) {}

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

  @Post("environments/:id/stop")
  @HttpCode(202)
  stop(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<Environment> {
    return this.environments.stop(owner(req), id);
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
