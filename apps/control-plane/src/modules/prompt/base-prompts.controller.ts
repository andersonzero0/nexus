import { Controller, Get, Inject, Param } from "@nestjs/common";
import type { BasePromptVersion } from "@nexus/contracts";
import { estimateTokens } from "@nexus/domain";
import { z } from "zod";
import { notFound } from "../../common/errors.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { PromptContextService, type BaseVersionRow } from "./prompt-context.service.js";

const VersionPipe = new ZodValidationPipe(z.coerce.number().int().positive());

/** The platform's published base prompts (FR-017: comparison with a Custom copy). */
@Controller("base-prompts")
export class BasePromptsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PromptContextService) private readonly context: PromptContextService,
  ) {}

  private async dto(v: BaseVersionRow): Promise<BasePromptVersion> {
    const row = await this.db.query.basePromptVersions.findFirst({ where: (t, { eq }) => eq(t.version, v.version) });
    return {
      version: v.version,
      publishedAt: (row?.publishedAt ?? new Date()).toISOString().slice(0, 10),
      coreText: v.core,
      memoryRulesText: v.memoryRules,
      tokens: { core: estimateTokens(v.core), withMemoryRules: estimateTokens(v.core + "\n" + v.memoryRules) },
    };
  }

  @Get("current")
  async current(): Promise<BasePromptVersion> {
    return this.dto(await this.context.currentBaseFor());
  }

  @Get(":version")
  async byVersion(@Param("version", VersionPipe) version: number): Promise<BasePromptVersion> {
    const row = await this.context.baseVersionRow(version);
    if (!row) throw notFound("Base prompt version");
    return this.dto(row);
  }
}
