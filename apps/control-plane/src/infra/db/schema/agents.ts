import { AGENT_STATUSES, MEMORY_MODES, TOOL_KINDS, RESOURCE_TYPES } from "@nexus/contracts";
import type { JsonSchema, ModelSettings } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, numeric, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { inList, nexus, tstz } from "./_shared.js";
import { localUsers } from "./identity.js";
import { integrations } from "./integrations.js";
import { providerCredentials } from "./providers.js";

/**
 * Agents are NOT bound to any environment (FR-003, Principle II): there is deliberately no environment column or FK.
 */
export const agents = nexus.table(
  "agents",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    instructions: text("instructions").notNull().default(""),
    enabled: boolean("enabled").notNull().default(true),
    status: text("status").notNull(),
    statusReasons: jsonb("status_reasons").$type<string[]>().notNull().default([]),
    providerCredentialId: uuid("provider_credential_id").references(() => providerCredentials.id, { onDelete: "set null" }),
    modelId: text("model_id"),
    modelSettings: jsonb("model_settings").$type<ModelSettings>().notNull(),
    memoryMode: text("memory_mode").notNull().default("none"),
    limitMaxSteps: integer("limit_max_steps").notNull().default(50),
    limitMaxDurationS: integer("limit_max_duration_s").notNull().default(1800),
    limitMaxSpendUsd: numeric("limit_max_spend_usd", { precision: 10, scale: 4 }),
    version: integer("version").notNull().default(1),
    /** Spec 004: monotonic allocator of memory `ref_no` (never reused), incremented under the agent row lock. */
    memoryRefSeq: integer("memory_ref_seq").notNull().default(0),
    /** Spec 004: +1 on every owner memory change; part of the conversation frame key. */
    memoryOwnerRev: integer("memory_owner_rev").notNull().default(0),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
    deletedAt: tstz("deleted_at"),
  },
  (t) => [
    uniqueIndex("agents_owner_name_live_uq").on(t.ownerId, t.name).where(sql`${t.deletedAt} IS NULL`),
    index("agents_owner_idx").on(t.ownerId),
    index("agents_provider_credential_idx").on(t.providerCredentialId),
    check("agents_status_chk", inList(t.status, AGENT_STATUSES)),
    check("agents_memory_mode_chk", inList(t.memoryMode, MEMORY_MODES)),
    check("agents_name_chk", sql`char_length(${t.name}) BETWEEN 1 AND 80`),
    check("agents_description_chk", sql`char_length(${t.description}) <= 2000`),
    check("agents_instructions_chk", sql`char_length(${t.instructions}) <= 100000`),
    check("agents_limit_steps_chk", sql`${t.limitMaxSteps} BETWEEN 1 AND 500`),
    check("agents_limit_duration_chk", sql`${t.limitMaxDurationS} BETWEEN 10 AND 86400`),
    check("agents_limit_spend_chk", sql`${t.limitMaxSpendUsd} IS NULL OR ${t.limitMaxSpendUsd} > 0`),
  ],
);

export const tools = nexus.table(
  "tools",
  {
    id: uuid("id").primaryKey(),
    key: text("key").notNull().unique(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    kind: text("kind").notNull(),
    resourceType: text("resource_type"),
    capabilityKey: text("capability_key"),
    /** MCP tools (`kind = mcp`) belong to an integration; deleting the integration removes them (and, by cascade, their grants). */
    integrationId: uuid("integration_id").references(() => integrations.id, { onDelete: "cascade" }),
    inputSchema: jsonb("input_schema").$type<JsonSchema>().notNull(),
    outputSchema: jsonb("output_schema").$type<JsonSchema>(),
    /** JSON Pointers masked in approvals/timeline. */
    sensitiveParams: jsonb("sensitive_params").$type<string[]>().notNull().default([]),
    safeToRetry: boolean("safe_to_retry").notNull().default(false),
    producesVisual: boolean("produces_visual").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    /** Spec 004: platform aids are never assignable, never listed by `GET /tools`; offered per run. */
    platformAid: boolean("platform_aid").notNull().default(false),
  },
  (t) => [
    check("tools_kind_chk", inList(t.kind, TOOL_KINDS)),
    check("tools_resource_type_chk", sql`${t.resourceType} IS NULL OR ${inList(t.resourceType, RESOURCE_TYPES)}`),
    check("tools_resource_binding_chk", sql`(${t.kind} = 'global') = (${t.resourceType} IS NULL)`),
  ],
);

export const agentToolAssignments = nexus.table(
  "agent_tool_assignments",
  {
    agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
    toolId: uuid("tool_id").notNull().references(() => tools.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.toolId] }), index("agent_tool_assignments_tool_idx").on(t.toolId)],
);
