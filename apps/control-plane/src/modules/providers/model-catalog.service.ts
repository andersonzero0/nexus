import { Inject, Injectable } from "@nestjs/common";
import type { ModelCatalogEntry, PricingPatch, VisionPatch } from "@nexus/contracts";
import { guessVision, uuidv7 } from "@nexus/domain";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { notFound } from "../../common/errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { findBundledPrice } from "../../infra/db/seeds/price-list.js";
import { modelCatalogEntries, providerCredentials } from "../../infra/db/schema/index.js";
import type { DiscoveredModel } from "./verifiers/verifier.js";

type Row = typeof modelCatalogEntries.$inferSelect;

const num = (v: string | null): number | null => (v === null ? null : Number(v));

export const toCatalogDto = (r: Row): ModelCatalogEntry => ({
  id: r.id,
  providerCredentialId: r.providerCredentialId,
  modelId: r.modelId,
  displayName: r.displayName,
  available: r.available,
  contextWindow: r.contextWindow,
  contextWindowSource: r.contextWindow === null ? null : (r.contextWindowSource as ModelCatalogEntry["contextWindowSource"]),
  maxOutputTokens: r.maxOutputTokens,
  priceInputPerMTok: num(r.priceInputPerMtok),
  priceOutputPerMTok: num(r.priceOutputPerMtok),
  priceCacheReadPerMTok: num(r.priceCacheReadPerMtok),
  priceSource: r.priceSource as ModelCatalogEntry["priceSource"],
  supportsVision: r.supportsVision,
  visionSource: r.visionSource as ModelCatalogEntry["visionSource"],
  refreshedAt: r.refreshedAt.toISOString(),
});

@Injectable()
export class ModelCatalogService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(credentialId: string, db: DbOrTx = this.db): Promise<ModelCatalogEntry[]> {
    const rows = await db.select().from(modelCatalogEntries).where(eq(modelCatalogEntries.providerCredentialId, credentialId)).orderBy(modelCatalogEntries.modelId);
    return rows.map(toCatalogDto);
  }

  async find(credentialId: string, modelId: string, db: DbOrTx = this.db): Promise<Row | undefined> {
    return (
      await db
        .select()
        .from(modelCatalogEntries)
        .where(and(eq(modelCatalogEntries.providerCredentialId, credentialId), eq(modelCatalogEntries.modelId, modelId)))
        .limit(1)
    )[0];
  }

  /**
   * Upserts the models the endpoint reported (`available = true`), marks previously known models that are no longer
   * listed as unavailable, and seeds bundled prices (`published`) for newly seen models. User-set prices are kept.
   */
  async applyDiscovery(credentialId: string, kind: string, models: readonly DiscoveredModel[], db: DbOrTx = this.db): Promise<void> {
    const now = new Date();
    const seen = models.map((m) => m.modelId);
    for (const m of models) {
      const bundled = kind === "anthropic" ? findBundledPrice("anthropic", m.modelId) : undefined;
      await db
        .insert(modelCatalogEntries)
        .values({
          id: uuidv7(),
          providerCredentialId: credentialId,
          modelId: m.modelId,
          displayName: m.displayName,
          available: true,
          contextWindow: m.contextWindow ?? null,
          contextWindowSource: m.contextWindow ? (m.contextWindowSource ?? "provider") : null,
          maxOutputTokens: m.maxOutputTokens ?? null,
          priceInputPerMtok: bundled ? String(bundled.inputPerMTok) : null,
          priceOutputPerMtok: bundled ? String(bundled.outputPerMTok) : null,
          priceCacheReadPerMtok: bundled?.cacheReadPerMTok != null ? String(bundled.cacheReadPerMTok) : null,
          priceSource: bundled ? "published" : "none",
          supportsVision: m.supportsVision ?? guessVision(m.modelId, kind),
          visionSource: "detected",
          refreshedAt: now,
        })
        .onConflictDoUpdate({
          target: [modelCatalogEntries.providerCredentialId, modelCatalogEntries.modelId],
          set: { displayName: m.displayName, available: true, contextWindow: m.contextWindow ?? null, contextWindowSource: m.contextWindow ? (m.contextWindowSource ?? "provider") : null, maxOutputTokens: m.maxOutputTokens ?? null, refreshedAt: now,
            // a detected value follows what the server says (else the name); the owner's choice is never overwritten by a refresh
            supportsVision: sql`CASE WHEN ${modelCatalogEntries.visionSource} = 'detected' THEN ${m.supportsVision ?? guessVision(m.modelId, kind)} ELSE ${modelCatalogEntries.supportsVision} END`,
          },
        });
    }
    const stale = and(eq(modelCatalogEntries.providerCredentialId, credentialId), seen.length > 0 ? notInArray(modelCatalogEntries.modelId, seen) : undefined);
    await db.update(modelCatalogEntries).set({ available: false, refreshedAt: now }).where(stale);
  }

  /** When verification fails nothing is known to be available. */
  async markAllUnavailable(credentialId: string, db: DbOrTx = this.db): Promise<void> {
    await db.update(modelCatalogEntries).set({ available: false }).where(eq(modelCatalogEntries.providerCredentialId, credentialId));
  }

  async patchPricing(ownerId: string, credentialId: string, modelId: string, patch: PricingPatch): Promise<ModelCatalogEntry> {
    const owned = (
      await this.db.select({ id: providerCredentials.id }).from(providerCredentials).where(and(eq(providerCredentials.id, credentialId), eq(providerCredentials.ownerId, ownerId))).limit(1)
    )[0];
    if (!owned) throw notFound("Provider credential");
    const rows = await this.db
      .update(modelCatalogEntries)
      .set({
        priceInputPerMtok: String(patch.inputPerMTok),
        priceOutputPerMtok: String(patch.outputPerMTok),
        priceCacheReadPerMtok: patch.cacheReadPerMTok === undefined ? null : String(patch.cacheReadPerMTok),
        priceSource: "user",
      })
      .where(and(eq(modelCatalogEntries.providerCredentialId, credentialId), eq(modelCatalogEntries.modelId, modelId)))
      .returning();
    const row = rows[0];
    if (!row) throw notFound("Model");
    return toCatalogDto(row);
  }

  async patchVision(ownerId: string, credentialId: string, modelId: string, patch: VisionPatch): Promise<ModelCatalogEntry> {
    const owned = (
      await this.db.select({ id: providerCredentials.id }).from(providerCredentials).where(and(eq(providerCredentials.id, credentialId), eq(providerCredentials.ownerId, ownerId))).limit(1)
    )[0];
    if (!owned) throw notFound("Provider credential");
    const rows = await this.db
      .update(modelCatalogEntries)
      .set({ supportsVision: patch.supportsVision, visionSource: "owner" })
      .where(and(eq(modelCatalogEntries.providerCredentialId, credentialId), eq(modelCatalogEntries.modelId, modelId)))
      .returning();
    const row = rows[0];
    if (!row) throw notFound("Model");
    return toCatalogDto(row);
  }

  async availableModelIds(credentialIds: string[]): Promise<Row[]> {
    if (credentialIds.length === 0) return [];
    return this.db.select().from(modelCatalogEntries).where(inArray(modelCatalogEntries.providerCredentialId, credentialIds));
  }
}
