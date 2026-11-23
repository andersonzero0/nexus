import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from "@nestjs/common";
import { AgentPromptSettingsPatchSchema, type AgentPromptSettings, type AgentPromptSettingsPatch } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { PromptSettingsService } from "./prompt-settings.service.js";

const IdPipe = new ZodValidationPipe(z.uuid());
const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";

@Controller("agents/:id/prompt-settings")
export class PromptSettingsController {
  constructor(@Inject(PromptSettingsService) private readonly settings: PromptSettingsService) {}

  @Get()
  get(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<AgentPromptSettings> {
    return this.settings.get(owner(req), id);
  }

  @Patch()
  patch(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(AgentPromptSettingsPatchSchema)) body: AgentPromptSettingsPatch): Promise<AgentPromptSettings> {
    return this.settings.patch(owner(req), id, body);
  }

  @Post("dismiss-notice")
  @HttpCode(200)
  dismiss(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<AgentPromptSettings> {
    return this.settings.dismissNotice(owner(req), id);
  }
}
