import { MAX_MEMORY_CHARS } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { check, index, text, uuid } from "drizzle-orm/pg-core";
import { nexus, tstz } from "./_shared.js";
import { agents } from "./agents.js";
import { executions } from "./executions.js";

/** Persistent agent memory (FR-004). Rows only exist for `memory_mode = persistent`; written solely via `memory.save`. */
export const agentMemoryItems = nexus.table(
  "agent_memory_items",
  {
    id: uuid("id").primaryKey(),
    agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    sourceExecutionId: uuid("source_execution_id").references(() => executions.id, { onDelete: "set null" }),
    createdAt: tstz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("agent_memory_items_agent_idx").on(t.agentId, t.createdAt),
    check("agent_memory_items_content_chk", sql`char_length(${t.content}) BETWEEN 1 AND ${sql.raw(String(MAX_MEMORY_CHARS))}`),
  ],
);
