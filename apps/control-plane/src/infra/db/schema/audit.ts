import { sql } from "drizzle-orm";
import { check, index, jsonb, text, uuid } from "drizzle-orm/pg-core";
import { nexus, tstz } from "./_shared.js";

export const AUDIT_ACTOR_KINDS = ["user", "agent", "platform"] as const;
export const AUDIT_OUTCOMES = ["success", "denied", "failed"] as const;

/**
 * Append-only (research R5). No foreign keys: records outlive executions, agents and resources.
 * UPDATE/DELETE/TRUNCATE are rejected by a trigger and revoked from the DB role (see custom migration).
 */
export const auditRecords = nexus.table(
  "audit_records",
  {
    id: uuid("id").primaryKey(),
    at: tstz("at").notNull().defaultNow(),
    actorKind: text("actor_kind").notNull(),
    actorId: uuid("actor_id"),
    action: text("action").notNull(),
    targetKind: text("target_kind").notNull(),
    targetId: uuid("target_id"),
    /** NO FK: survives execution deletion. */
    executionId: uuid("execution_id"),
    outcome: text("outcome").notNull(),
    /** Redacted before insert. */
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    index("audit_records_at_idx").on(t.at),
    index("audit_records_execution_idx").on(t.executionId),
    index("audit_records_target_idx").on(t.targetKind, t.targetId),
    check("audit_actor_kind_chk", sql`${t.actorKind} IN ('user','agent','platform')`),
    check("audit_outcome_chk", sql`${t.outcome} IN ('success','denied','failed')`),
  ],
);
