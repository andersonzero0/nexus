import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index.js";

export type Database = ReturnType<typeof createDatabase>["db"];
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Anything that can run queries: the pool-backed db or a transaction. */
export type DbOrTx = Database | Tx;

export function createDatabase(databaseUrl: string, opts: { max?: number } = {}) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: opts.max ?? 10 });
  // An idle-client error must not crash the process.
  pool.on("error", (err) => {
    console.error("pg pool error", err.message);
  });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

export const DATABASE = Symbol("NEXUS_DATABASE");
export const PG_POOL = Symbol("NEXUS_PG_POOL");
