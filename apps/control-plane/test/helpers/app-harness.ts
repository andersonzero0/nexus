import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { TestApiClient, startPostgres, type TestPostgres } from "@nexus/testkit";
import { createApp } from "../../src/bootstrap.js";
import { loadConfig, type NexusConfig } from "../../src/infra/config/config.js";
import { createDatabase } from "../../src/infra/db/client.js";
import { migrateAndSeed } from "../../src/infra/db/migrate.js";

export interface Harness {
  readonly app: INestApplication;
  readonly config: NexusConfig;
  readonly baseUrl: string;
  readonly origin: string;
  readonly postgres: TestPostgres;
  readonly dataDir: string;
  /** Fresh client (own cookie jar) sending the allowed Origin and CSRF header. */
  client(): TestApiClient;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      s.close(() => {
        if (addr && typeof addr === "object") resolve(addr.port);
        else reject(new Error("no port"));
      });
    });
    s.on("error", reject);
  });
}

/** Boots the real control plane against a throwaway Postgres (no Redis; the queue is disabled). */
export async function startHarness(extraEnv: Record<string, string> = {}): Promise<Harness> {
  const postgres = await startPostgres();
  const dataDir = mkdtempSync(join(tmpdir(), "nexus-it-"));
  const port = await freePort();
  const config = loadConfig({
    NEXUS_DATA: dataDir,
    NEXUS_CONTROL_PLANE_PORT: String(port),
    DATABASE_URL: postgres.url,
    REDIS_URL: "redis://127.0.0.1:1",
    NEXUS_ALLOWED_ORIGINS: `http://127.0.0.1:${String(port)},http://localhost:${String(port)}`,
    NEXUS_LOG_LEVEL: "silent",
    ...extraEnv,
  });
  const { db, pool } = createDatabase(config.databaseUrl, { max: 2 });
  await migrateAndSeed(db);
  await pool.end();
  const app = await createApp(config, { queue: false });
  await app.listen(config.port, config.host);
  const origin = `http://127.0.0.1:${String(port)}`;
  return {
    app,
    config,
    baseUrl: `${origin}/api`,
    origin,
    postgres,
    dataDir,
    client: () => new TestApiClient(`${origin}/api`, { origin, csrf: true }),
    stop: async () => {
      await app.close();
      await postgres.stop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
