import type { PromptLayerSizes, ToolLeftOut, ToolManifestEntry } from "@nexus/contracts";
import { BASE_MODES, REMINDER_KINDS } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, text, uuid } from "drizzle-orm/pg-core";
import { bytea, inList, nexus, tstz } from "./_shared.js";
import { agents } from "./agents.js";
import { conversations } from "./conversations.js";
import { executions } from "./executions.js";
import { localUsers } from "./identity.js";

export const FRAME_REFRESH_REASONS = ["memory_changed", "memory_item_inactive", "tools_changed", "date_changed", "base_changed"] as const;
export const PROMPT_TEST_STATES = ["queued", "running", "done", "failed", "expired"] as const;

/** Platform base prompt versions: seeded at boot from code, immutable (trigger). */
export const basePromptVersions = nexus.table(
  "base_prompt_versions",
  {
    version: integer("version").primaryKey(),
    coreText: text("core_text").notNull(),
    memoryRulesText: text("memory_rules_text").notNull(),
    sha256: text("sha256").notNull(),
    publishedAt: tstz("published_at").notNull(),
  },
  (t) => [check("base_prompt_versions_version_chk", sql`${t.version} >= 1`)],
);

/** One row per agent, created on the first change. No row = every default. */
export const agentPromptSettings = nexus.table(
  "agent_prompt_settings",
  {
    agentId: uuid("agent_id").primaryKey().references(() => agents.id, { onDelete: "cascade" }),
    baseMode: text("base_mode").notNull().default("default"),
    customText: text("custom_text"),
    customBasedOnVersion: integer("custom_based_on_version").references(() => basePromptVersions.version),
    noticeDismissedVersion: integer("notice_dismissed_version").references(() => basePromptVersions.version),
    remindersEnabled: boolean("reminders_enabled").notNull().default(true),
    lessonReview: boolean("lesson_review").notNull().default(false),
    memoryCeiling: integer("memory_ceiling").notNull().default(200),
    toolSelectionEnabled: boolean("tool_selection_enabled").notNull().default(true),
    toolLimitCount: integer("tool_limit_count").notNull().default(12),
    toolLimitTokens: integer("tool_limit_tokens").notNull().default(1500),
    pinnedToolKeys: text("pinned_tool_keys").array().notNull().default(sql`'{}'::text[]`),
    rev: integer("rev").notNull().default(1),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("agent_prompt_settings_base_mode_chk", inList(t.baseMode, BASE_MODES)),
    check("agent_prompt_settings_custom_text_chk", sql`${t.customText} IS NULL OR char_length(btrim(${t.customText})) BETWEEN 1 AND 8000`),
    check("agent_prompt_settings_custom_required_chk", sql`${t.baseMode} <> 'custom' OR ${t.customText} IS NOT NULL`),
    check("agent_prompt_settings_custom_version_chk", sql`(${t.customText} IS NULL) = (${t.customBasedOnVersion} IS NULL)`),
    check("agent_prompt_settings_ceiling_chk", sql`${t.memoryCeiling} BETWEEN 10 AND 1000`),
    check("agent_prompt_settings_tool_count_chk", sql`${t.toolLimitCount} BETWEEN 1 AND 64`),
    check("agent_prompt_settings_tool_tokens_chk", sql`${t.toolLimitTokens} BETWEEN 200 AND 20000`),
    check("agent_prompt_settings_pins_chk", sql`cardinality(${t.pinnedToolKeys}) <= 20`),
    check("agent_prompt_settings_rev_chk", sql`${t.rev} >= 1`),
  ],
);

/** The assembled prompt of an execution, written at its first claim and read by every later claim and by the gateway. */
export const runPrompts = nexus.table(
  "run_prompts",
  {
    executionId: uuid("execution_id").primaryKey().references(() => executions.id, { onDelete: "cascade" }),
    baseMode: text("base_mode").notNull(),
    baseVersion: integer("base_version").references(() => basePromptVersions.version),
    systemText: text("system_text").notNull(),
    layers: jsonb("layers").$type<PromptLayerSizes>().notNull(),
    memoryItemIds: uuid("memory_item_ids").array().notNull().default(sql`'{}'::uuid[]`),
    toolsSent: jsonb("tools_sent").$type<ToolManifestEntry[]>().notNull(),
    toolKeysSent: text("tool_keys_sent").array().notNull().default(sql`'{}'::text[]`),
    toolsLeftOut: jsonb("tools_left_out").$type<ToolLeftOut[]>().notNull().default(sql`'[]'::jsonb`),
    toolsFound: text("tools_found").array().notNull().default(sql`'{}'::text[]`),
    aids: text("aids").array().notNull().default(sql`'{}'::text[]`),
    selectionActive: boolean("selection_active").notNull().default(false),
    reductions: text("reductions").array().notNull().default(sql`'{}'::text[]`),
    excerptChars: integer("excerpt_chars").notNull(),
    remindersEnabled: boolean("reminders_enabled").notNull().default(true),
    reminderSentAt: tstz("reminder_sent_at"),
    reminderKind: text("reminder_kind"),
    modelId: text("model_id").notNull(),
    contextWindow: integer("context_window"),
    nameRejections: integer("name_rejections").notNull().default(0),
    permissionDenials: integer("permission_denials").notNull().default(0),
    recovered: boolean("recovered").notNull().default(false),
    aggregated: boolean("aggregated").notNull().default(false),
    createdAt: tstz("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("run_prompts_base_mode_chk", inList(t.baseMode, BASE_MODES)),
    check("run_prompts_reminder_kind_chk", sql`${t.reminderKind} IS NULL OR ${inList(t.reminderKind, REMINDER_KINDS)}`),
    check("run_prompts_tools_found_chk", sql`cardinality(${t.toolsFound}) <= 8`),
    check("run_prompts_excerpt_chk", sql`${t.excerptChars} > 0`),
    index("run_prompts_unaggregated_idx").on(t.aggregated).where(sql`${t.aggregated} = false`),
  ],
);

/** Stable per-conversation selections (memory layer snapshot, tool selection) so the prompt prefix does not change every turn. */
export const conversationPromptFrames = nexus.table(
  "conversation_prompt_frames",
  {
    conversationId: uuid("conversation_id").primaryKey().references(() => conversations.id, { onDelete: "cascade" }),
    frameKey: text("frame_key").notNull(),
    requestText: text("request_text").notNull(),
    memoryItemIds: uuid("memory_item_ids").array().notNull().default(sql`'{}'::uuid[]`),
    memoryLayerText: text("memory_layer_text"),
    memoryOwnerRev: integer("memory_owner_rev").notNull().default(0),
    toolKeys: text("tool_keys").array().notNull().default(sql`'{}'::text[]`),
    toolsFound: text("tools_found").array().notNull().default(sql`'{}'::text[]`),
    builtAt: tstz("built_at").notNull().defaultNow(),
    refreshedAt: tstz("refreshed_at").notNull().defaultNow(),
    refreshReason: text("refresh_reason"),
  },
  (t) => [
    check("conversation_prompt_frames_request_chk", sql`char_length(${t.requestText}) <= 2000`),
    check("conversation_prompt_frames_reason_chk", sql`${t.refreshReason} IS NULL OR ${inList(t.refreshReason, FRAME_REFRESH_REASONS)}`),
  ],
);

export interface PromptTestResultJson {
  readonly text: string;
  readonly toolCalls: readonly { readonly name: string; readonly input: unknown; readonly verdict: "will_run" | "would_ask_approval" | "would_be_denied"; readonly reason?: string }[];
  readonly durationMs: number;
  readonly promptTokens: number;
  readonly outputTokens: number;
}

/** Ephemeral dry runs of a prompt configuration. Never referenced by executions, history, conversations or transcripts. */
export const promptTests = nexus.table(
  "prompt_tests",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
    groupId: uuid("group_id").notNull(),
    label: text("label").notNull(),
    config: jsonb("config").$type<{ baseMode: "default" | "custom" | "off"; customText?: string }>().notNull(),
    sampleText: text("sample_text").notNull(),
    systemText: text("system_text").notNull(),
    tools: jsonb("tools").$type<ToolManifestEntry[]>().notNull(),
    state: text("state").notNull().default("queued"),
    result: jsonb("result").$type<PromptTestResultJson>(),
    error: jsonb("error").$type<{ code: string; message: string }>(),
    tokenHash: bytea("token_hash"),
    runnerId: text("runner_id"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    expiresAt: tstz("expires_at").notNull(),
  },
  (t) => [
    index("prompt_tests_owner_state_idx").on(t.ownerId, t.state),
    index("prompt_tests_expires_idx").on(t.expiresAt),
    check("prompt_tests_label_chk", sql`${t.label} IN ('A','B')`),
    check("prompt_tests_state_chk", inList(t.state, PROMPT_TEST_STATES)),
    check("prompt_tests_sample_chk", sql`char_length(${t.sampleText}) BETWEEN 1 AND 4000`),
  ],
);
