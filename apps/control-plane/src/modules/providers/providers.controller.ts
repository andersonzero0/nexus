import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import {
  ModelsQuerySchema,
  PricingPatchSchema,
  ProviderCreateSchema,
  ProviderPatchSchema,
  VisionPatchSchema,
  type ModelCatalogEntry,
  type PricingPatch,
  type ProviderCreate,
  type ProviderCredential,
  type ProviderDeleteResult,
  type ProviderPatch,
  type VisionPatch,
} from "@nexus/contracts";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { validationFailed } from "../../common/errors.js";
import { z } from "zod";
import type { AuthedRequest } from "../auth/session.guard.js";
import { ProvidersService } from "./providers.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

@Controller("providers")
export class ProvidersController {
  constructor(@Inject(ProvidersService) private readonly providers: ProvidersService) {}

  @Get()
  list(@Req() req: AuthedRequest): Promise<ProviderCredential[]> {
    return this.providers.list(owner(req));
  }

  @Post()
  @HttpCode(201)
  create(@Req() req: AuthedRequest, @Body(new ZodValidationPipe(ProviderCreateSchema)) body: ProviderCreate): Promise<ProviderCredential> {
    return this.providers.create(owner(req), body);
  }

  @Patch(":id")
  patch(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(ProviderPatchSchema)) body: ProviderPatch): Promise<ProviderCredential> {
    return this.providers.patch(owner(req), id, body);
  }

  @Delete(":id")
  @HttpCode(200)
  delete(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ProviderDeleteResult> {
    return this.providers.delete(owner(req), id);
  }

  @Post(":id/verify")
  @HttpCode(200)
  verify(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ProviderCredential> {
    return this.providers.verify(owner(req), id);
  }

  @Get(":id/models")
  models(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query() query: unknown): Promise<ModelCatalogEntry[]> {
    const parsed = ModelsQuerySchema.safeParse(query);
    if (!parsed.success) throw validationFailed(parsed.error.issues.map((i) => ({ path: i.path.filter((p): p is string | number => typeof p !== "symbol"), message: i.message })));
    return this.providers.models(owner(req), id, parsed.data.refresh === "true");
  }

  @Patch(":id/models/:modelId/pricing")
  pricing(
    @Req() req: AuthedRequest,
    @Param("id", IdPipe) id: string,
    @Param("modelId") modelId: string,
    @Body(new ZodValidationPipe(PricingPatchSchema)) body: PricingPatch,
  ): Promise<ModelCatalogEntry> {
    return this.providers.patchPricing(owner(req), id, modelId, body);
  }

  @Patch(":id/models/:modelId/vision")
  vision(
    @Req() req: AuthedRequest,
    @Param("id", IdPipe) id: string,
    @Param("modelId") modelId: string,
    @Body(new ZodValidationPipe(VisionPatchSchema)) body: VisionPatch,
  ): Promise<ModelCatalogEntry> {
    return this.providers.patchVision(owner(req), id, modelId, body);
  }
}
