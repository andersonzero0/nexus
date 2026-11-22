import { Controller, Get, Inject, Query, Req } from "@nestjs/common";
import { HistoryQuerySchema, type HistoryPage, type HistoryQuery } from "@nexus/contracts";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { HistoryService } from "./history.service.js";

@Controller()
export class HistoryController {
  constructor(@Inject(HistoryService) private readonly history: HistoryService) {}

  @Get("history")
  list(@Req() req: AuthedRequest, @Query(new ZodValidationPipe(HistoryQuerySchema)) q: HistoryQuery): Promise<HistoryPage> {
    return this.history.list(req.session?.ownerId ?? "", q);
  }
}
