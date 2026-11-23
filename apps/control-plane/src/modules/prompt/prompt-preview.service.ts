import { Inject, Injectable } from "@nestjs/common";
import { getBuiltinTool, toolGroupOf, type PromptPreview, type PromptPreviewRequest, type PromptTestConfig, type ToolManifestEntry } from "@nexus/contracts";
import { customCopyText, estimateTokens } from "@nexus/domain";
import { and, eq, isNull } from "drizzle-orm";
import { notFound } from "../../common/errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agents } from "../../infra/db/schema/index.js";
import { ModelCatalogService } from "../providers/model-catalog.service.js";
import { PromptAssemblyService } from "./prompt-assembly.service.js";
import { PromptContextService } from "./prompt-context.service.js";

export interface BuiltPrompt {
  readonly preview: PromptPreview;
  readonly tools: ToolManifestEntry[];
  /** Estimated tokens of the whole request (system + tools + sample), for display. */
  readonly promptTokens: number;
}

/** What a run of this agent would receive for a sample request, with optional unsaved edits of the base. Stores nothing. */
@Injectable()
export class PromptPreviewService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(PromptAssemblyService) private readonly assembly: PromptAssemblyService,
    @Inject(PromptContextService) private readonly context: PromptContextService,
    @Inject(ModelCatalogService) private readonly catalog: ModelCatalogService,
  ) {}

  async build(ownerId: string, agentId: string, req: PromptPreviewRequest, db: DbOrTx = this.db): Promise<BuiltPrompt> {
    const agent = (await db.select().from(agents).where(and(eq(agents.id, agentId), eq(agents.ownerId, ownerId), isNull(agents.deletedAt))).limit(1))[0];
    if (!agent) throw notFound("Agent");
    const persistent = agent.memoryMode === "persistent";
    const model = agent.providerCredentialId && agent.modelId ? await this.catalog.find(agent.providerCredentialId, agent.modelId, db) : undefined;
    const window = { tokens: model?.contextWindow ?? null, source: model?.contextWindow ? ((model.contextWindowSource as "provider" | "runtime_probe" | "assumed_default" | null) ?? "provider") : null };
    const stored = await this.context.settingsFor(agentId, db);

    let settingsOverride: { baseMode: "default" | "custom" | "off"; customText: string | null; customBasedOnVersion: number | null } | undefined;
    if (req.override) {
      const o: PromptTestConfig = req.override;
      if (o.baseMode === "custom") {
        const current = await this.context.currentBaseFor(db);
        const text = o.customText !== undefined && o.customText.trim() !== "" ? o.customText : (stored.customText ?? customCopyText({ version: current.version, publishedAt: "", core: current.core, memoryRules: current.memoryRules }, persistent));
        settingsOverride = { baseMode: "custom", customText: text, customBasedOnVersion: stored.customBasedOnVersion ?? current.version };
      } else {
        settingsOverride = { baseMode: o.baseMode, customText: stored.customText, customBasedOnVersion: stored.customBasedOnVersion };
      }
    }
    const sample = req.sampleRequest?.trim() ?? "";
    const p = await this.assembly.assembleForPreview(db, {
      agentId, ownerId, memoryMode: agent.memoryMode as "none" | "persistent", resourceScope: null, instructions: agent.instructions,
      modelId: agent.modelId ?? "", window, sampleText: sample, settingsOverride,
    });
    const a = p.assembly;
    const whyOf = new Map(p.offer.sent.map((x) => [x.key, x]));
    const sent: PromptPreview["tools"]["sent"] = [
      ...p.tools.map((t) => ({ key: t.key, tokens: estimateTokens(JSON.stringify(t)), why: whyOf.get(t.key)?.why ?? ("all" as const), group: whyOf.get(t.key)?.group ?? toolGroupOf({ key: t.key, kind: t.kind, resourceType: getBuiltinTool(t.key)?.resourceType ?? null, integrationId: t.kind === "mcp" ? (t.key.split(".")[1] ?? null) : null }) })),
      ...p.offer.aidManifests.map((t) => ({ key: t.key, tokens: estimateTokens(JSON.stringify(t)), why: "aid" as const })),
    ];
    const leftOut = [...a.toolsLeftOut];
    for (const key of p.unusablePins) if (!leftOut.some((l) => l.key === key)) leftOut.push({ key, reason: "pin_not_permitted" });
    const preview: PromptPreview = {
      layers: a.layers.map((l) => ({ kind: l.kind, text: l.text, tokens: l.tokens })),
      system: a.system,
      totalTokens: a.totalTokens,
      tools: { sent, leftOut, totalTokens: sent.reduce((n, t) => n + t.tokens, 0), selectionActive: p.offer.selectionActive },
      memory: p.memory.map((m) => ({ ref: `m${String(m.ref)}`, type: m.type, score: Math.round(m.score * 1000) / 1000 })),
      reductions: [...a.reductions],
      fits: a.fits,
      limitTokens: a.limitTokens,
      windowTokens: window.tokens,
      sampleRequestUsed: sample.length > 0,
      basedOnCurrentGrants: true,
      baseVersion: p.baseVersion,
    };
    return { preview, tools: p.tools, promptTokens: a.estimateTokens };
  }
}
