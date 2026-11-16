import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { loadConfig } from "../config/config.js";
import { createDatabase, type Database } from "./client.js";
import { runSeeds } from "./seeds/index.js";

const here = dirname(fileURLToPath(import.meta.url));
/** drizzle/ sits at the package root: src/infra/db → ../../../drizzle (same depth in dist/). */
export const MIGRATIONS_FOLDER = join(here, "..", "..", "..", "drizzle");

export async function migrateAndSeed(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER, migrationsSchema: "nexus", migrationsTable: "__drizzle_migrations" });
  await runSeeds(db);
}

async function main(): Promise<void> {
  const config = loadConfig();
  const { db, pool } = createDatabase(config.databaseUrl, { max: 2 });
  try {
    await migrateAndSeed(db);
    console.warn("nexus: migrations and seeds applied");
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    console.error("nexus: migration failed", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
