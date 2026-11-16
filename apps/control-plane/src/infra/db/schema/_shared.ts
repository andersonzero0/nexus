import { customType, pgSchema, timestamp } from "drizzle-orm/pg-core";

/** All NEXUS tables live in the `nexus` schema (T039). */
export const nexus = pgSchema("nexus");

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

import { type AnyPgColumn } from "drizzle-orm/pg-core";
import { sql, type SQL } from "drizzle-orm";

/** `col IN ('a','b',…)` CHECK expression from a contract constant list (keeps DB and Zod enums in lockstep). */
export const inList = (col: AnyPgColumn, values: readonly string[]): SQL =>
  sql`${col} IN (${sql.join(values.map((v) => sql.raw(`'${v.replaceAll("'", "''")}'`)), sql.raw(","))})`;
