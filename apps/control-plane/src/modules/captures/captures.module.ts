import { Module } from "@nestjs/common";
import { CapturesController } from "../executions/captures.controller.js";
import { ScreenshotController } from "../environments/screenshot.controller.js";
import { GatewayModule } from "../gateway/gateway.module.js";

/** Visual evidence endpoints: stored after-action captures and the live screenshot fallback. */
@Module({ imports: [GatewayModule], controllers: [CapturesController, ScreenshotController] })
export class CapturesModule {}
