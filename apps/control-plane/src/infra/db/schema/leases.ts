import { sql } from "drizzle-orm";
import { check, index, uniqueIndex, uuid, text } from "drizzle-orm/pg-core";
import { inList, nexus, tstz } from "./_shared.js";
import { executions } from "./executions.js";
import { resources } from "./resources.js";

export const LEASE_HOLDER_KINDS = ["execution", "user_control"] as const;

/** Exclusive-resource leases; `user_control` holds make agent operations on the resource `held`. */
export const resourceLeases = nexus.table(
  "resource_leases",
  {
    id: uuid("id").primaryKey(),
    resourceId: uuid("resource_id").notNull().references(() => resources.id, { onDelete: "cascade" }),
    holderKind: text("holder_kind").notNull(),
    executionId: uuid("execution_id").references(() => executions.id, { onDelete: "cascade" }),
    acquiredAt: tstz("acquired_at").notNull().defaultNow(),
    releasedAt: tstz("released_at"),
  },
  (t) => [
    // At most one open lease per resource (T124): the DB, not application code, guarantees exclusivity.
    uniqueIndex("resource_leases_open_uq").on(t.resourceId).where(sql`${t.releasedAt} IS NULL`),
    index("resource_leases_execution_idx").on(t.executionId),
    check("resource_leases_holder_chk", inList(t.holderKind, LEASE_HOLDER_KINDS)),
    check("resource_leases_execution_chk", sql`(${t.holderKind} = 'execution') = (${t.executionId} IS NOT NULL)`),
  ],
);
