import { RESOURCE_TYPES } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { boolean, check, index, jsonb, text, uuid } from "drizzle-orm/pg-core";
import { inList, nexus, tstz } from "./_shared.js";
import { localUsers } from "./identity.js";

export const RESOURCE_ORIGIN_KINDS = ["environment", "host", "integration", "manual"] as const;
export const RESOURCE_STATUSES = ["available", "unavailable", "disconnected", "unauthorized"] as const;

/** Environment/integration rows are created by later stories; `origin_id` is therefore a plain polymorphic id. */
export const resources = nexus.table(
  "resources",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    originKind: text("origin_kind").notNull(),
    originId: uuid("origin_id"),
    name: text("name").notNull(),
    status: text("status").notNull().default("unavailable"),
    exclusive: boolean("exclusive").notNull().default(false),
    /** Subset of the type's capability catalog. */
    capabilities: jsonb("capabilities").$type<string[]>().notNull().default([]),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** Spec 004 (FR-024): the owner's "when to use" note, 1–200 chars after trim; empty is stored as null. */
    usageNote: text("usage_note"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
    deletedAt: tstz("deleted_at"),
  },
  (t) => [
    check("resources_usage_note_chk", sql`${t.usageNote} IS NULL OR char_length(${t.usageNote}) BETWEEN 1 AND 200`),
    index("resources_owner_idx").on(t.ownerId),
    index("resources_origin_idx").on(t.originKind, t.originId),
    check("resources_type_chk", inList(t.type, RESOURCE_TYPES)),
    check("resources_origin_kind_chk", inList(t.originKind, RESOURCE_ORIGIN_KINDS)),
    check("resources_status_chk", inList(t.status, RESOURCE_STATUSES)),
  ],
);
