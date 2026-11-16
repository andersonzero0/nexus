import { Controller, Delete, Get, HttpCode, Inject, Param, Req } from "@nestjs/common";
import type { MemoryItem } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { MemoryService } from "./memory.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

@Controller("agents/:id/memory")
export class MemoryController {
  constructor(@Inject(MemoryService) private readonly memory: MemoryService) {}

  @Get()
  list(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<MemoryItem[]> {
    return this.memory.list(owner(req), id);
  }

  @Delete()
  @HttpCode(204)
  async clear(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<void> {
    await this.memory.clear(owner(req), id);
  }

  @Delete(":itemId")
  @HttpCode(204)
  async remove(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("itemId", IdPipe) itemId: string): Promise<void> {
    await this.memory.remove(owner(req), id, itemId);
  }
}
