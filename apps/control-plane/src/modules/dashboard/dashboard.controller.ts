import { Controller, Get, Inject, Req } from "@nestjs/common";
import type { Dashboard } from "@nexus/contracts";
import type { AuthedRequest } from "../auth/session.guard.js";
import { DashboardService } from "./dashboard.service.js";

/** `GET /dashboard` (FR-060). */
@Controller("dashboard")
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  @Get()
  get(@Req() req: AuthedRequest): Promise<Dashboard> {
    return this.dashboard.get(req.session?.ownerId ?? "");
  }
}
