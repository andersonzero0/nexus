import { customType, pgSchema, timestamp } from "drizzle-orm/pg-core";

/** All NEXUS tables live in the `nexus` schema (T039). */
export const nexus = pgSchema("nexus");

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
