import { sql } from "drizzle-orm";
import { boolean, check, index, integer, text, uuid } from "drizzle-orm/pg-core";
import { nexus, tstz } from "./_shared.js";

/** Exactly one row in the first release; `/auth/setup` is only callable while zero rows exist. */
export const localUsers = nexus.table("local_users", {
  id: uuid("id").primaryKey(),
  passphraseHash: text("passphrase_hash").notNull(),
  createdAt: tstz("created_at").notNull().defaultNow(),
  updatedAt: tstz("updated_at").notNull().defaultNow(),
});

export const sessions = nexus.table(
  "sessions",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    /** SHA-256 (hex) of the raw session token carried in the cookie. */
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: tstz("created_at").notNull().defaultNow(),
    lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
    /** Absolute expiry (7 d by default); idle expiry is derived from `last_seen_at`. */
    expiresAt: tstz("expires_at").notNull(),
  },
  (t) => [index("sessions_owner_idx").on(t.ownerId)],
);

export const userSettings = nexus.table("user_settings", {
  ownerId: uuid("owner_id").primaryKey().references(() => localUsers.id, { onDelete: "cascade" }),
  monitoringQuality: text("monitoring_quality").notNull().default("balanced"),
  resourceWaitLimitS: integer("resource_wait_limit_s").default(600),
  approvalExpiryS: integer("approval_expiry_s"),
  retentionExecutionDays: integer("retention_execution_days"),
  retentionVisualDays: integer("retention_visual_days").notNull().default(30),
  retentionModelCaptureDays: integer("retention_model_capture_days").notNull().default(30),
  modelCaptureEnabled: boolean("model_capture_enabled").notNull().default(true),
  updatedAt: tstz("updated_at").notNull().defaultNow(),
}, (t) => [
  // enum enforced in the DB as well as by Zod
  check("user_settings_quality_chk", sql`${t.monitoringQuality} IN ('low','balanced','high')`),
  check("user_settings_retention_chk", sql`${t.retentionVisualDays} >= 0 AND ${t.retentionModelCaptureDays} >= 0`),
]);
