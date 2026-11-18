import { Body, Controller, Delete, Get, Inject, Param, Post, Req } from "@nestjs/common";
import { HostFolderCreateSchema, HostTerminalCreateSchema, type HostFolderCreate, type HostOverview, type HostResource, type HostRevokeResult, type HostTerminalCreate } from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { HostService } from "./host.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

/** `/host` (US8, FR-031..FR-033). */
@Controller("host")
export class HostController {
  constructor(@Inject(HostService) private readonly host: HostService) {}

  @Get()
  overview(@Req() req: AuthedRequest): Promise<HostOverview> {
    return this.host.overview(owner(req));
  }

  @Post("folders")
  enableFolder(@Req() req: AuthedRequest, @Body(new ZodValidationPipe(HostFolderCreateSchema)) body: HostFolderCreate): Promise<HostResource> {
    return this.host.enableFolder(owner(req), body);
  }

  @Post("terminal")
  enableTerminal(@Req() req: AuthedRequest, @Body(new ZodValidationPipe(HostTerminalCreateSchema)) body: HostTerminalCreate): Promise<HostResource> {
    return this.host.enableTerminal(owner(req), body);
  }

  @Delete(":resourceId")
  revoke(@Req() req: AuthedRequest, @Param("resourceId", IdPipe) id: string): Promise<HostRevokeResult> {
    return this.host.revoke(owner(req), id);
  }
}
