import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import {
  MemoryApproveSchema, MemoryBulkDeleteSchema, MemoryCreateSchema, MemoryListQuerySchema, MemoryPatchSchema, MemoryTeachSchema,
  type MemoryApprove, type MemoryBulkDelete, type MemoryCreate, type MemoryItem, type MemoryListQuery, type MemoryPatch, type MemorySummary, type MemoryTeach,
} from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { MemoryService } from "./memory.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

/** `/agents/:id/memory` (spec 004 FR-042–FR-045): the owner's view of what an agent remembers. Every change is audited and bumps `memory_owner_rev`. */
@Controller("agents/:id/memory")
export class MemoryController {
  constructor(@Inject(MemoryService) private readonly memory: MemoryService) {}

  @Get()
  list(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(new ZodValidationPipe(MemoryListQuerySchema)) q: MemoryListQuery): Promise<MemoryItem[]> {
    return this.memory.list(owner(req), id, q);
  }

  @Get("summary")
  summary(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<MemorySummary> {
    return this.memory.summary(owner(req), id);
  }

  @Post()
  create(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(MemoryCreateSchema)) body: MemoryCreate): Promise<MemoryItem> {
    return this.memory.create(owner(req), id, body);
  }

  @Post("teach")
  teach(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(MemoryTeachSchema)) body: MemoryTeach): Promise<MemoryItem> {
    return this.memory.teach(owner(req), id, body);
  }

  @Post("bulk-delete")
  @HttpCode(200)
  bulkDelete(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(MemoryBulkDeleteSchema)) body: MemoryBulkDelete): Promise<{ removed: number }> {
    return this.memory.bulkDelete(owner(req), id, body.ids);
  }

  @Delete()
  @HttpCode(204)
  async clear(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<void> {
    await this.memory.clear(owner(req), id);
  }

  @Patch(":itemId")
  patch(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("itemId", IdPipe) itemId: string, @Body(new ZodValidationPipe(MemoryPatchSchema)) body: MemoryPatch): Promise<MemoryItem> {
    return this.memory.patch(owner(req), id, itemId, body);
  }

  @Post(":itemId/approve")
  @HttpCode(200)
  approve(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("itemId", IdPipe) itemId: string, @Body(new ZodValidationPipe(MemoryApproveSchema)) body: MemoryApprove): Promise<MemoryItem> {
    return this.memory.approve(owner(req), id, itemId, body);
  }

  @Post(":itemId/reject")
  @HttpCode(204)
  async reject(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("itemId", IdPipe) itemId: string): Promise<void> {
    await this.memory.reject(owner(req), id, itemId);
  }

  @Delete(":itemId")
  @HttpCode(204)
  async remove(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("itemId", IdPipe) itemId: string): Promise<void> {
    await this.memory.remove(owner(req), id, itemId);
  }
}
