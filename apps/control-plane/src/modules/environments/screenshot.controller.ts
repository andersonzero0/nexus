import { Controller, Get, Header, Inject, Param, Req, StreamableFile } from "@nestjs/common";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { LiveCaptureService } from "../gateway/live-capture.service.js";

const IdPipe = new ZodValidationPipe(z.uuid());

@Controller("environments/:id/screenshot")
export class ScreenshotController {
  constructor(@Inject(LiveCaptureService) private readonly live: LiveCaptureService) {}

  /** Monitor fallback (FR-046): `image/webp` of the running desktop. */
  @Get()
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async screenshot(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<StreamableFile> {
    const img = await this.live.desktopScreenshot(req.session?.ownerId ?? "", id);
    return new StreamableFile(img.data, { type: img.contentType });
  }
}
