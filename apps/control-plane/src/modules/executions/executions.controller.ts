import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req } from "@nestjs/common";
import {
  EventsQuerySchema,
  ExecutionListQuerySchema,
  ExecutionSubmitSchema,
  type CancelResult,
  type PauseResult,
  type EventsQuery,
  type ExecutionDetail,
  type ExecutionListQuery,
  type ExecutionStep,
  type ExecutionSubmit,
  type ExecutionSubmitted,
  type ExecutionSummary,
  type ModelCapture,
  type Page,
  type ToolOutput,
  type ToolInvocation,
} from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import type { WireEvent } from "../realtime/event-source.js";
import { CancelService } from "./cancel.service.js";
import { DeleteExecutionService } from "./delete.service.js";
import { PauseService } from "./pause.service.js";
import { ExecutionsQueryService } from "./executions-query.service.js";
import { ExecutionsService } from "./executions.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

@Controller()
export class ExecutionsController {
  constructor(
    @Inject(ExecutionsService) private readonly executions: ExecutionsService,
    @Inject(ExecutionsQueryService) private readonly queries: ExecutionsQueryService,
    @Inject(CancelService) private readonly cancelService: CancelService,
    @Inject(PauseService) private readonly pauseService: PauseService,
    @Inject(DeleteExecutionService) private readonly deleter: DeleteExecutionService,
  ) {}

  @Post("agents/:id/executions")
  @HttpCode(202)
  submit(@Req() req: AuthedRequest, @Param("id", IdPipe) agentId: string, @Body(new ZodValidationPipe(ExecutionSubmitSchema)) body: ExecutionSubmit): Promise<ExecutionSubmitted> {
    return this.executions.submit(owner(req), agentId, body);
  }

  @Get("executions")
  list(@Req() req: AuthedRequest, @Query(new ZodValidationPipe(ExecutionListQuerySchema)) q: ExecutionListQuery): Promise<Page<ExecutionSummary>> {
    return this.queries.list(owner(req), q);
  }

  @Get("executions/:id")
  detail(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ExecutionDetail> {
    return this.queries.detail(owner(req), id);
  }

  @Get("executions/:id/events")
  events(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(new ZodValidationPipe(EventsQuerySchema)) q: EventsQuery): Promise<WireEvent[]> {
    return this.queries.events(owner(req), id, q.afterSeq, q.limit);
  }

  @Get("executions/:id/steps")
  steps(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ExecutionStep[]> {
    return this.queries.steps(owner(req), id);
  }

  @Get("executions/:id/tool-invocations")
  toolInvocations(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ToolInvocation[]> {
    return this.queries.toolInvocations(owner(req), id);
  }

  @Get("executions/:id/tool-invocations/:invId/output")
  toolOutput(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("invId", IdPipe) invId: string): Promise<ToolOutput> {
    return this.queries.toolOutput(owner(req), id, invId);
  }

  @Get("executions/:id/steps/:stepId/model-capture")
  modelCapture(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("stepId", IdPipe) stepId: string): Promise<ModelCapture> {
    return this.queries.modelCapture(owner(req), id, stepId);
  }

  @Delete("executions/:id")
  @HttpCode(204)
  async remove(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<void> {
    await this.deleter.deleteByUser(owner(req), id);
  }

  @Post("executions/:id/cancel")
  @HttpCode(202)
  cancel(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<CancelResult> {
    return this.cancelService.cancel(owner(req), id);
  }

  @Post("executions/:id/pause")
  @HttpCode(202)
  pause(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<PauseResult> {
    return this.pauseService.pause(owner(req), id);
  }

  @Post("executions/:id/resume")
  @HttpCode(202)
  resume(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<PauseResult> {
    return this.pauseService.resume(owner(req), id);
  }
}
