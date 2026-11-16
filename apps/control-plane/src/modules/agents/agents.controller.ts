import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import {
  AgentCreateSchema,
  AgentDeleteQuerySchema,
  AgentDisableSchema,
  AgentListQuerySchema,
  AgentPatchSchema,
  type Agent,
  type AgentAccess,
  type AgentCreateParsed,
  type AgentDisable,
  type AgentPatch,
  type AgentSummary,
} from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { AgentsService } from "./agents.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

@Controller("agents")
export class AgentsController {
  constructor(@Inject(AgentsService) private readonly agents: AgentsService) {}

  @Get()
  list(@Req() req: AuthedRequest, @Query(new ZodValidationPipe(AgentListQuerySchema)) q: z.infer<typeof AgentListQuerySchema>): Promise<AgentSummary[]> {
    return this.agents.list(owner(req), q.status);
  }

  @Post()
  @HttpCode(201)
  create(@Req() req: AuthedRequest, @Body(new ZodValidationPipe(AgentCreateSchema)) body: AgentCreateParsed): Promise<Agent> {
    return this.agents.create(owner(req), body);
  }

  @Get(":id")
  get(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<Agent> {
    return this.agents.get(owner(req), id);
  }

  @Patch(":id")
  patch(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(AgentPatchSchema)) body: AgentPatch): Promise<Agent> {
    return this.agents.patch(owner(req), id, body);
  }

  @Post(":id/enable")
  @HttpCode(200)
  enable(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<Agent> {
    return this.agents.enable(owner(req), id);
  }

  @Post(":id/disable")
  @HttpCode(200)
  disable(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(AgentDisableSchema)) body: AgentDisable): Promise<Agent> {
    return this.agents.disable(owner(req), id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  async delete(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(new ZodValidationPipe(AgentDeleteQuerySchema)) q: z.infer<typeof AgentDeleteQuerySchema>): Promise<void> {
    await this.agents.delete(owner(req), id, q.deleteHistory === "true");
  }

  @Get(":id/access")
  access(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<AgentAccess> {
    return this.agents.access(owner(req), id);
  }
}
