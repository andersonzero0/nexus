import { Body, Controller, HttpCode, Inject, Param, Post, Req } from "@nestjs/common";
import { PromptPreviewRequestSchema, type PromptPreview, type PromptPreviewRequest } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { PromptPreviewService } from "./prompt-preview.service.js";

const IdPipe = new ZodValidationPipe(z.uuid());

/** `POST /agents/:id/prompt/preview` (FR-019/020): the same assembly as a run, with nothing stored. */
@Controller("agents/:id/prompt/preview")
export class PreviewController {
  constructor(@Inject(PromptPreviewService) private readonly preview: PromptPreviewService) {}

  @Post()
  @HttpCode(200)
  async post(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(PromptPreviewRequestSchema)) body: PromptPreviewRequest): Promise<PromptPreview> {
    return (await this.preview.build(req.session?.ownerId ?? "", id, body)).preview;
  }
}
