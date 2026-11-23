import { MAX_MEMORY_CHARS, MEMORY_TYPES } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { check, index, integer, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { inList, nexus, tstz } from "./_shared.js";
import { agents } from "./agents.js";
import { conversations } from "./conversations.js";
import { executions } from "./executions.js";

export const MEMORY_STATUSES = ["active", "pending"] as const;
export const MEMORY_PENDING_REASONS = ["lesson_review", "verbatim_output"] as const;
export const MEMORY_ORIGIN_KINDS = ["execution", "conversation", "owner", "unknown"] as const;
export const MEMORY_CHANGED_BY = ["agent", "owner"] as const;

/** Persistent agent memory (FR-004, spec 004 FR-030–FR-045). Rows only exist for `memory_mode = persistent` (kept when it changes, FR-045). */
export const agentMemoryItems = nexus.table(
  "agent_memory_items",
  {
    id: uuid("id").primaryKey(),
    agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    sourceExecutionId: uuid("source_execution_id").references(() => executions.id, { onDelete: "set null" }),
    createdAt: tstz("created_at").notNull().defaultNow(),
    type: text("type").notNull().default("fact"),
    status: text("status").notNull().default("active"),
    /** Non-null iff `status = 'pending'`. */
    pendingReason: text("pending_reason"),
    /** The model sees `m<ref_no>`; allocated from `agents.memory_ref_seq`, never reused. */
    refNo: integer("ref_no").notNull(),
    originKind: text("origin_kind").notNull().default("unknown"),
    originConversationId: uuid("origin_conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
    lastChangedBy: text("last_changed_by").notNull().default("agent"),
    useCount: integer("use_count").notNull().default(0),
    lastUsedAt: tstz("last_used_at"),
    lastConfirmedAt: tstz("last_confirmed_at").notNull().defaultNow(),
    /** sha256(lower(collapse_ws(trim(content)))): no duplicates per agent (FR-035). */
    contentNormSha256: text("content_norm_sha256").notNull(),
  },
  (t) => [
    index("agent_memory_items_agent_idx").on(t.agentId, t.createdAt),
    index("agent_memory_items_agent_status_idx").on(t.agentId, t.status, t.lastConfirmedAt.desc()),
    uniqueIndex("agent_memory_items_agent_ref_uq").on(t.agentId, t.refNo),
    uniqueIndex("agent_memory_items_agent_norm_uq").on(t.agentId, t.contentNormSha256),
    check("agent_memory_items_content_chk", sql`char_length(${t.content}) BETWEEN 1 AND ${sql.raw(String(MAX_MEMORY_CHARS))}`),
    check("agent_memory_items_type_chk", inList(t.type, MEMORY_TYPES)),
    check("agent_memory_items_status_chk", inList(t.status, MEMORY_STATUSES)),
    check("agent_memory_items_pending_reason_chk", sql`(${t.status} = 'pending') = (${t.pendingReason} IS NOT NULL)`),
    check("agent_memory_items_pending_reason_enum_chk", sql`${t.pendingReason} IS NULL OR ${inList(t.pendingReason, MEMORY_PENDING_REASONS)}`),
    check("agent_memory_items_origin_chk", inList(t.originKind, MEMORY_ORIGIN_KINDS)),
    check("agent_memory_items_changed_by_chk", inList(t.lastChangedBy, MEMORY_CHANGED_BY)),
  ],
);
