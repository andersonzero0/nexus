import { CAPTURE_PHASES, CAPTURE_SOURCES } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { check, index, integer, text, uuid } from "drizzle-orm/pg-core";
import { inList, nexus, tstz } from "./_shared.js";
import { blobs } from "./blobs.js";
import { executionEvents, executions, toolInvocations } from "./executions.js";
import { resources } from "./resources.js";

/** Every image of a turn: after-action and fallback screenshots (FR-046/047) and images that came back in a tool result. `resource_id` is null when no resource produced it (e.g. MCP). `execution_id` is null for monitor polling captures (kept ≤ 5 min). */
export const visualCaptures = nexus.table(
  "visual_captures",
  {
    id: uuid("id").primaryKey(),
    executionId: uuid("execution_id").references(() => executions.id, { onDelete: "cascade" }),
    resourceId: uuid("resource_id").references(() => resources.id, { onDelete: "cascade" }),
    source: text("source").notNull().default("screenshot"),
    toolInvocationId: uuid("tool_invocation_id").references(() => toolInvocations.id, { onDelete: "set null" }),
    eventId: uuid("event_id").references(() => executionEvents.id, { onDelete: "set null" }),
    phase: text("phase").notNull(),
    blobId: uuid("blob_id").notNull().references(() => blobs.id, { onDelete: "restrict" }),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    capturedAt: tstz("captured_at").notNull().defaultNow(),
    deleteAfter: tstz("delete_after").notNull(),
  },
  (t) => [
    index("visual_captures_execution_idx").on(t.executionId, t.capturedAt),
    index("visual_captures_delete_after_idx").on(t.deleteAfter),
    check("visual_captures_phase_chk", inList(t.phase, CAPTURE_PHASES)),
    check("visual_captures_source_chk", inList(t.source, CAPTURE_SOURCES)),
    check("visual_captures_size_chk", sql`${t.width} > 0 AND ${t.height} > 0`),
  ],
);
