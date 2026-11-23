import { OWNER_LABELS } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { check, date, integer, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { inList, nexus, tstz } from "./_shared.js";
import { agents } from "./agents.js";
import { executions } from "./executions.js";

export const QUALITY_BASE_MODES = ["default", "custom", "off", "unknown"] as const;

/** Owner marks on a run or turn (FR-060): what went wrong, in the owner's words. */
export const ownerLabels = nexus.table(
  "owner_labels",
  {
    id: uuid("id").primaryKey(),
    executionId: uuid("execution_id").notNull().references(() => executions.id, { onDelete: "cascade" }),
    /** Denormalized for the agent-delete hook. */
    agentId: uuid("agent_id").notNull(),
    label: text("label").notNull(),
    note: text("note"),
    createdAt: tstz("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("owner_labels_execution_label_uq").on(t.executionId, t.label),
    check("owner_labels_label_chk", inList(t.label, OWNER_LABELS)),
    check("owner_labels_note_chk", sql`${t.note} IS NULL OR char_length(${t.note}) <= 500`),
  ],
);

/** Counts only: no content, no FK to executions, so retention of runs leaves the aggregates (FR-062). */
export const agentQualityDaily = nexus.table(
  "agent_quality_daily",
  {
    agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    baseMode: text("base_mode").notNull(),
    baseVersion: integer("base_version").notNull(),
    modelId: text("model_id").notNull(),
    runs: integer("runs").notNull().default(0),
    runsNameRejection: integer("runs_name_rejection").notNull().default(0),
    nameRejections: integer("name_rejections").notNull().default(0),
    runsEndedAfterFailure: integer("runs_ended_after_failure").notNull().default(0),
    runsRecovered: integer("runs_recovered").notNull().default(0),
    runsPermissionDenied: integer("runs_permission_denied").notNull().default(0),
    labelInvented: integer("label_invented").notNull().default(0),
    labelDoneWithoutDoing: integer("label_done_without_doing").notNull().default(0),
    labelBeyondRequest: integer("label_beyond_request").notNull().default(0),
    labelOther: integer("label_other").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.agentId, t.day, t.baseMode, t.baseVersion, t.modelId] }),
    check("agent_quality_daily_base_mode_chk", inList(t.baseMode, QUALITY_BASE_MODES)),
  ],
);
