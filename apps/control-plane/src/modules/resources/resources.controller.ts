import { Controller, Get, Inject, Param, Query, Req } from "@nestjs/common";
import { ResourceListQuerySchema, type ResourceDetail, type ResourceSummary } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { ResourcesService } from "./resources.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());
const QueryPipe = new ZodValidationPipe(ResourceListQuerySchema);

@Controller("resources")
export class ResourcesController {
  constructor(@Inject(ResourcesService) private readonly resources: ResourcesService) {}

  @Get()
  list(@Req() req: AuthedRequest, @Query(QueryPipe) query: z.infer<typeof ResourceListQuerySchema>): Promise<ResourceSummary[]> {
    return this.resources.list(owner(req), query);
  }

  @Get(":id")
  get(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ResourceDetail> {
    return this.resources.get(owner(req), id);
  }
}
