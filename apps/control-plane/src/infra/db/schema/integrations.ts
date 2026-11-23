import { sql } from "drizzle-orm";
import { boolean, check, index, integer, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { INTEGRATION_KINDS, INTEGRATION_STATUSES } from "@nexus/contracts";
import { bytea, inList, nexus, tstz } from "./_shared.js";
import { localUsers } from "./identity.js";

/**
 * MCP integrations (data-model `integrations`, US9). Registering one creates a `resources` row (`mcp_server`,
 * `origin_kind = integration`, `origin_id` = this id) and one `tools` row per discovered tool; deleting it removes them.
 * The bearer token is stored ciphertext-only (AES-GCM, same envelope as provider credentials) and never returned.
 */
export const integrations = nexus.table(
  "integrations",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("mcp_streamable_http"),
    url: text("url").notNull(),
    authCiphertext: bytea("auth_ciphertext"),
    keyVersion: integer("key_version"),
    status: text("status").notNull().default("disconnected"),
    /** Short, redacted reason shown next to a status that is not `connected`. */
    statusReason: text("status_reason"),
    lastCheckedAt: tstz("last_checked_at"),
    /** Spec 004 (FR-025/026): server `initialize` instructions (sanitized, redacted, ≤ 4,000), the derived one-line description, the owner switch. */
    serverInstructions: text("server_instructions"),
    derivedDescription: text("derived_description"),
    useServerDescription: boolean("use_server_description").notNull().default(true),
    describedAt: tstz("described_at"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("integrations_owner_name_uq").on(t.ownerId, t.name),
    index("integrations_owner_idx").on(t.ownerId),
    check("integrations_server_instructions_chk", sql`${t.serverInstructions} IS NULL OR char_length(${t.serverInstructions}) <= 4000`),
    check("integrations_derived_description_chk", sql`${t.derivedDescription} IS NULL OR char_length(${t.derivedDescription}) <= 160`),
    check("integrations_kind_chk", inList(t.kind, INTEGRATION_KINDS)),
    check("integrations_status_chk", inList(t.status, INTEGRATION_STATUSES)),
    check("integrations_auth_chk", sql`(${t.authCiphertext} IS NULL) = (${t.keyVersion} IS NULL)`),
  ],
);
