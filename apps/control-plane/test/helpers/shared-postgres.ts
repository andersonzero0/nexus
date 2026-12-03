import { startPostgres, type TestPostgres } from "@nexus/testkit";
import { createDatabase } from "../../src/infra/db/client.js";
import { migrateAndSeed } from "../../src/infra/db/migrate.js";

/**
 * Vitest globalSetup for the integration suite: ONE Postgres container for the whole run, with a template database that is already migrated and seeded.
 * Each test file then gets its own database with `CREATE DATABASE ... TEMPLATE` (milliseconds) instead of starting a container and migrating (about 5 s,
 * and 75 containers at once starved Docker and caused the timing flakes). A test that needs a pristine server (migration from scratch) still calls
 * `startPostgres()` itself.
 *
 * OPT-IN: `NEXUS_TEST_SHARED_PG=on pnpm test:integration`. Measured 2026-12-03: wall time 160 s -> 100-115 s, but with it on, stream-proxy.test.ts (real desktop
 * image) fails every time, even with its own database, and 4-8 other tests fail on timing under load. Not understood, so it is off by default.
 */
export const TEMPLATE_DB = "nexus_template";
export const SHARED_PG_ENV = "NEXUS_TEST_SHARED_PG_URL";

let pg: TestPostgres | undefined;

export async function setup(): Promise<void> {
  if (process.env["NEXUS_TEST_SHARED_PG"] !== "on") return;
  pg = await startPostgres();
  const admin = new URL(pg.url);
  const { Client } = await import("pg");
  const c = new Client({ connectionString: pg.url });
  await c.connect();
  await c.query(`CREATE DATABASE ${TEMPLATE_DB}`);
  await c.end();
  const tpl = new URL(pg.url);
  tpl.pathname = `/${TEMPLATE_DB}`;
  const { db, pool } = createDatabase(tpl.toString(), { max: 1 });
  await migrateAndSeed(db);
  await pool.end();
  process.env[SHARED_PG_ENV] = admin.toString();
}

export async function teardown(): Promise<void> {
  await pg?.stop();
}
