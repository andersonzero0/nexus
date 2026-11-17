import { Controller, Delete, HttpCode, Inject, Param, Post, Req } from "@nestjs/common";
import type { ControlLease } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { ControlService } from "./control.service.js";

const IdPipe = new ZodValidationPipe(z.uuid());

@Controller("resources/:id/control")
export class ControlController {
  constructor(@Inject(ControlService) private readonly control: ControlService) {}

  @Post()
  @HttpCode(200)
  take(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ControlLease> {
    return this.control.take(req.session?.ownerId ?? "", id);
  }

  @Delete()
  @HttpCode(204)
  async release(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<void> {
    await this.control.release(req.session?.ownerId ?? "", id);
  }
}
