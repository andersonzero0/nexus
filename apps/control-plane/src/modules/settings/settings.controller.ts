import { Body, Controller, Get, Inject, Patch, Req } from "@nestjs/common";
import { UserSettingsPatchSchema, type UserSettings, type UserSettingsPatch } from "@nexus/contracts";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { SettingsService } from "./settings.service.js";

@Controller("settings")
export class SettingsController {
  constructor(@Inject(SettingsService) private readonly settings: SettingsService) {}

  @Get()
  get(@Req() req: AuthedRequest): Promise<UserSettings> {
    return this.settings.get(req.session?.ownerId ?? "");
  }

  @Patch()
  patch(@Req() req: AuthedRequest, @Body(new ZodValidationPipe(UserSettingsPatchSchema)) body: UserSettingsPatch): Promise<UserSettings> {
    return this.settings.patch(req.session?.ownerId ?? "", body);
  }
}
