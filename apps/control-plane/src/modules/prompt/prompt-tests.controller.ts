import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req } from "@nestjs/common";
import { PromptTestCreateSchema, type PromptTestCreate, type PromptTestCreated, type PromptTestView } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { PromptTestsService } from "./prompt-tests.service.js";

const IdPipe = new ZodValidationPipe(z.uuid());
const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";

@Controller()
export class PromptTestsController {
  constructor(@Inject(PromptTestsService) private readonly tests: PromptTestsService) {}

  @Post("agents/:id/prompt/tests")
  @HttpCode(202)
  create(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(PromptTestCreateSchema)) body: PromptTestCreate): Promise<PromptTestCreated> {
    return this.tests.create(owner(req), id, body);
  }

  @Get("prompt-tests/:id")
  get(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<PromptTestView> {
    return this.tests.get(owner(req), id);
  }
}
