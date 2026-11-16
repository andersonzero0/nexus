import { Controller, Get, Inject } from "@nestjs/common";
import type { ToolSummary } from "@nexus/contracts";
import { ToolsService } from "./tools.service.js";

/** `GET /tools` — the catalog with kind, resource type and capability (FR-039). */
@Controller("tools")
export class ToolsController {
  constructor(@Inject(ToolsService) private readonly tools: ToolsService) {}

  @Get()
  list(): Promise<ToolSummary[]> {
    return this.tools.list();
  }
}
