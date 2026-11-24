import { CONTEXT_WINDOW_SOURCES, PRICE_SOURCES, PROVIDER_STATUSES } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, numeric, text, unique, uuid } from "drizzle-orm/pg-core";
import { bytea, inList, nexus, tstz } from "./_shared.js";
import { localUsers } from "./identity.js";

export const providerCredentials = nexus.table(
  "provider_credentials",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    /** Registry-validated string, not a DB enum: new provider kinds are additive (FR-009). */
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    baseUrl: text("base_url"),
    /** AES-256-GCM ciphertext; null for keyless local endpoints. Never returned by the API. */
    secretCiphertext: bytea("secret_ciphertext"),
    keyVersion: integer("key_version"),
    /** Last 4 characters only (FR-007). */
    secretHint: text("secret_hint"),
    sendsDataExternally: boolean("sends_data_externally").notNull(),
    status: text("status").notNull().default("unverified"),
    statusReason: text("status_reason"),
    lastVerifiedAt: tstz("last_verified_at"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("provider_credentials_owner_label_uq").on(t.ownerId, t.label),
    index("provider_credentials_owner_idx").on(t.ownerId),
    check("provider_credentials_status_chk", inList(t.status, PROVIDER_STATUSES)),
    check("provider_credentials_label_chk", sql`char_length(${t.label}) BETWEEN 1 AND 80`),
    check("provider_credentials_secret_pair_chk", sql`(${t.secretCiphertext} IS NULL) = (${t.keyVersion} IS NULL)`),
  ],
);

export const modelCatalogEntries = nexus.table(
  "model_catalog_entries",
  {
    id: uuid("id").primaryKey(),
    providerCredentialId: uuid("provider_credential_id").notNull().references(() => providerCredentials.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    displayName: text("display_name").notNull(),
    available: boolean("available").notNull().default(true),
    contextWindow: integer("context_window"),
    /** Spec 003: where `context_window` came from; NULL when the window is unknown (R10). */
    contextWindowSource: text("context_window_source"),
    maxOutputTokens: integer("max_output_tokens"),
    priceInputPerMtok: numeric("price_input_per_mtok", { precision: 10, scale: 4 }),
    priceOutputPerMtok: numeric("price_output_per_mtok", { precision: 10, scale: 4 }),
    priceCacheReadPerMtok: numeric("price_cache_read_per_mtok", { precision: 10, scale: 4 }),
    priceSource: text("price_source").notNull().default("none"),
    /** Image pipeline: sent images only when true. `vision_source` 'owner' is never overwritten by a catalog refresh. */
    supportsVision: boolean("supports_vision").notNull().default(false),
    visionSource: text("vision_source").notNull().default("detected"),
    refreshedAt: tstz("refreshed_at").notNull().defaultNow(),
  },
  (t) => [
    unique("model_catalog_credential_model_uq").on(t.providerCredentialId, t.modelId),
    check("model_catalog_price_source_chk", inList(t.priceSource, PRICE_SOURCES)),
    check("model_catalog_vision_source_chk", sql`${t.visionSource} IN ('detected','owner')`),
    check("model_catalog_window_source_chk", sql`${t.contextWindowSource} IS NULL OR ${inList(t.contextWindowSource, CONTEXT_WINDOW_SOURCES)}`),
    check("model_catalog_window_pair_chk", sql`${t.contextWindow} IS NOT NULL OR ${t.contextWindowSource} IS NULL`),
  ],
);
