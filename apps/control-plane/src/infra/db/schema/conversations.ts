import { HANDOFF_MODES, HANDOFF_STATUSES, TITLE_SOURCES } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, numeric, text, unique, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { inList, nexus, tstz } from "./_shared.js";
import { agents } from "./agents.js";
import { executions } from "./executions.js";
import { localUsers } from "./identity.js";

/** Spec 003 data model. A conversation is a chain of turns; each turn is an `executions` row (`conversation_id`, `turn_number`). */
export const conversations = nexus.table(
  "conversations",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    /** Agents are soft-deleted; the conversation stays readable (FR-021). */
    agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "restrict" }),
    /** 1–120 chars. */
    title: text("title").notNull(),
    titleSource: text("title_source").notNull().default("auto"),
    /** Handoff note that starts this conversation, ≤ 20,000 chars, redacted. */
    seedNote: text("seed_note"),
    continuesFromId: uuid("continues_from_id").references((): AnyPgColumn => conversations.id, { onDelete: "set null" }),
    continuedById: uuid("continued_by_id").references((): AnyPgColumn => conversations.id, { onDelete: "set null" }),
    /** At most one non-terminal turn (FR-011); set/cleared only under the row lock. */
    activeTurnId: uuid("active_turn_id").references(() => executions.id, { onDelete: "set null" }),
    nextTurnNumber: integer("next_turn_number").notNull().default(1),
    /** Last reply step: input + cacheRead + output as reported by the provider (R9). */
    contextTokens: integer("context_tokens").notNull().default(0),
    contextModelId: text("context_model_id"),
    /** inputTokens / promptChars of the last reply step; calibrates the runtime window guard (R9). */
    tokensPerChar: numeric("tokens_per_char", { precision: 8, scale: 6 }),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    costPartial: boolean("cost_partial").notNull().default(false),
    toolTurns: integer("tool_turns").notNull().default(0),
    lastToolTurnAt: tstz("last_tool_turn_at"),
    /** Gap-free allocator for `conversation_events` (row lock). */
    lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
    createdAt: tstz("created_at").notNull().defaultNow(),
    lastActivityAt: tstz("last_activity_at").notNull().defaultNow(),
    archivedAt: tstz("archived_at"),
  },
  (t) => [
    index("conversations_owner_agent_activity_idx").on(t.ownerId, t.agentId, t.lastActivityAt.desc()),
    index("conversations_owner_tool_turn_idx").on(t.ownerId, t.lastToolTurnAt.desc()).where(sql`${t.toolTurns} > 0`),
    index("conversations_activity_idx").on(t.lastActivityAt),
    check("conversations_title_chk", sql`char_length(${t.title}) BETWEEN 1 AND 120`),
    check("conversations_title_source_chk", inList(t.titleSource, TITLE_SOURCES)),
    check("conversations_seed_note_chk", sql`${t.seedNote} IS NULL OR char_length(${t.seedNote}) <= 20000`),
    check("conversations_context_tokens_chk", sql`${t.contextTokens} >= 0`),
    check("conversations_tokens_per_char_chk", sql`${t.tokensPerChar} IS NULL OR ${t.tokensPerChar} > 0`),
    check("conversations_tool_turns_chk", sql`${t.toolTurns} >= 0`),
    check("conversations_continues_from_chk", sql`${t.continuesFromId} IS NULL OR ${t.continuesFromId} <> ${t.id}`),
  ],
);

/** Owner messages; also the pending queue. A message that starts a turn is inserted already `delivered`. */
export const conversationMessages = nexus.table(
  "conversation_messages",
  {
    id: uuid("id").primaryKey(),
    conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    /** Idempotency key from the client (R6). */
    clientMessageId: uuid("client_message_id").notNull(),
    /** 1–20,000 chars after trim, redacted. */
    text: text("text").notNull(),
    status: text("status").notNull(),
    /** Cascade, not set null: a delivered message belongs to its turn (`delivered ⇒ turn_id NOT NULL`), so it goes with the turn. */
    turnId: uuid("turn_id").references(() => executions.id, { onDelete: "cascade" }),
    /** NULL = it started the turn; n = injected before step n (FR-013). */
    deliveredStepIndex: integer("delivered_step_index"),
    createdAt: tstz("created_at").notNull().defaultNow(),
    deliveredAt: tstz("delivered_at"),
    discardedAt: tstz("discarded_at"),
  },
  (t) => [
    unique("conversation_messages_client_uq").on(t.conversationId, t.clientMessageId),
    unique("conversation_messages_ordinal_uq").on(t.conversationId, t.ordinal),
    index("conversation_messages_pending_idx").on(t.conversationId, t.ordinal).where(sql`${t.status} = 'pending'`),
    check("conversation_messages_status_chk", inList(t.status, ["pending", "delivered", "discarded"])),
    check("conversation_messages_text_chk", sql`char_length(${t.text}) BETWEEN 1 AND 20000`),
    check("conversation_messages_pending_chk", sql`${t.status} <> 'pending' OR (${t.turnId} IS NULL AND ${t.deliveredAt} IS NULL)`),
    check("conversation_messages_delivered_chk", sql`${t.status} <> 'delivered' OR (${t.turnId} IS NOT NULL AND ${t.deliveredAt} IS NOT NULL)`),
    check("conversation_messages_discarded_chk", sql`${t.status} <> 'discarded' OR ${t.discardedAt} IS NOT NULL`),
  ],
);

/** Insert-only: a trigger rejects UPDATE (see the migration). Same guarantees as `execution_events`. */
export const conversationEvents = nexus.table(
  "conversation_events",
  {
    id: uuid("id").primaryKey(),
    conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    type: text("type").notNull(),
    at: tstz("at").notNull().defaultNow(),
    actor: text("actor").notNull(),
    turnId: uuid("turn_id"),
    payload: jsonb("payload").$type<unknown>().notNull(),
  },
  (t) => [
    unique("conversation_events_conversation_seq_uq").on(t.conversationId, t.seq),
    check("conversation_events_actor_chk", inList(t.actor, ["user", "platform", "agent"])),
    check("conversation_events_seq_chk", sql`${t.seq} > 0`),
  ],
);

export const conversationHandoffs = nexus.table(
  "conversation_handoffs",
  {
    id: uuid("id").primaryKey(),
    fromConversationId: uuid("from_conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
    mode: text("mode").notNull(),
    /** The `handoff` turn (mode `agent`). */
    turnId: uuid("turn_id").references(() => executions.id, { onDelete: "set null" }),
    status: text("status").notNull(),
    /** Agent output, ≤ 20,000 chars, redacted. */
    draft: text("draft"),
    error: jsonb("error").$type<{ code: string; message: string }>(),
    toConversationId: uuid("to_conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    createdAt: tstz("created_at").notNull().defaultNow(),
    decidedAt: tstz("decided_at"),
  },
  (t) => [
    uniqueIndex("conversation_handoffs_generating_uq").on(t.fromConversationId).where(sql`${t.status} = 'generating'`),
    index("conversation_handoffs_from_idx").on(t.fromConversationId),
    check("conversation_handoffs_mode_chk", inList(t.mode, HANDOFF_MODES)),
    check("conversation_handoffs_status_chk", inList(t.status, HANDOFF_STATUSES)),
    check("conversation_handoffs_draft_chk", sql`${t.draft} IS NULL OR char_length(${t.draft}) <= 20000`),
  ],
);

