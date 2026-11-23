import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { LabelCreateSchema, OwnerLabelSchema, QualityQuerySchema, type LabelCreate, type LabelView, type OwnerLabel, type QualityQuery, type QualityView } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { QualityService } from "./quality.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

/** Owner labels on a run and the per-agent quality view (spec 004, FR-059–FR-062). */
@Controller()
export class QualityController {
  constructor(@Inject(QualityService) private readonly quality: QualityService) {}

  @Get("executions/:id/labels")
  list(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<LabelView[]> {
    return this.quality.listLabels(owner(req), id);
  }

  @Post("executions/:id/labels")
  add(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(LabelCreateSchema)) body: LabelCreate): Promise<LabelView> {
    return this.quality.addLabel(owner(req), id, body);
  }

  @Delete("executions/:id/labels/:label")
  @HttpCode(204)
  async remove(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("label", new ZodValidationPipe(OwnerLabelSchema)) label: OwnerLabel): Promise<void> {
    await this.quality.removeLabel(owner(req), id, label);
  }

  @Get("agents/:id/quality")
  view(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(new ZodValidationPipe(QualityQuerySchema)) q: QualityQuery): Promise<QualityView> {
    return this.quality.view(owner(req), id, q);
  }
}
