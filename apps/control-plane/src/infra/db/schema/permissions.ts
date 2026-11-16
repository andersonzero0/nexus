import { sql } from "drizzle-orm";
import { check, index, jsonb, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { inList, nexus, tstz } from "./_shared.js";
import { agents, tools } from "./agents.js";
import { localUsers } from "./identity.js";
import { resources } from "./resources.js";

export const GRANT_TARGET_KINDS = ["resource", "tool"] as const;

/**
 * Read by `validateSubmission` and the gateway in US1; US3 adds the write paths. Active = `revoked_at IS NULL`.
 * Only the user can grant or revoke (FR-037): `granted_by`/`revoked_by` can only be `user`.
 */
export const permissionGrants = nexus.table(
  "permission_grants",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
    targetKind: text("target_kind").notNull(),
    resourceId: uuid("resource_id").references(() => resources.id, { onDelete: "cascade" }),
    toolId: uuid("tool_id").references(() => tools.id, { onDelete: "cascade" }),
    capabilities: jsonb("capabilities").$type<string[]>().notNull(),
    restrictions: jsonb("restrictions").$type<Record<string, unknown>>().notNull().default({}),
    grantedAt: tstz("granted_at").notNull().defaultNow(),
    revokedAt: tstz("revoked_at"),
    grantedBy: text("granted_by").notNull().default("user"),
    revokedBy: text("revoked_by"),
  },
  (t) => [
    index("permission_grants_agent_idx").on(t.agentId),
    index("permission_grants_resource_idx").on(t.resourceId),
    uniqueIndex("permission_grants_active_resource_uq").on(t.agentId, t.resourceId).where(sql`${t.revokedAt} IS NULL AND ${t.targetKind} = 'resource'`),
    uniqueIndex("permission_grants_active_tool_uq").on(t.agentId, t.toolId).where(sql`${t.revokedAt} IS NULL AND ${t.targetKind} = 'tool'`),
    check("permission_grants_target_kind_chk", inList(t.targetKind, GRANT_TARGET_KINDS)),
    check(
      "permission_grants_target_chk",
      sql`(${t.targetKind} = 'resource' AND ${t.resourceId} IS NOT NULL AND ${t.toolId} IS NULL) OR (${t.targetKind} = 'tool' AND ${t.toolId} IS NOT NULL AND ${t.resourceId} IS NULL)`,
    ),
    check("permission_grants_caps_chk", sql`jsonb_typeof(${t.capabilities}) = 'array' AND jsonb_array_length(${t.capabilities}) > 0`),
    check("permission_grants_granted_by_chk", sql`${t.grantedBy} = 'user'`),
    check("permission_grants_revoked_by_chk", sql`${t.revokedBy} IS NULL OR ${t.revokedBy} = 'user'`),
  ],
);
