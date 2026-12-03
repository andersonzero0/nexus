import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { INTERNAL_API_BASE, INTERNAL_SOCKET_RELATIVE, RUNTIME_TOKEN_RELATIVE } from "@nexus/contracts";
import { TestApiClient, startPostgres, startRedis, type TestPostgres, type TestRedis } from "@nexus/testkit";
import pg from "pg";
import { createApp } from "../../src/bootstrap.js";
import { loadConfig, type NexusConfig } from "../../src/infra/config/config.js";
import { createDatabase } from "../../src/infra/db/client.js";
import { migrateAndSeed } from "../../src/infra/db/migrate.js";
import { SHARED_PG_ENV, TEMPLATE_DB } from "./shared-postgres.js";

export interface Harness {
  /** The running application; replaced by `restart()`. */
  readonly app: INestApplication;
  readonly config: NexusConfig;
  readonly baseUrl: string;
  readonly origin: string;
  readonly postgres: TestPostgres;
  readonly redis: TestRedis | undefined;
  readonly dataDir: string;
  /** Fresh client (own cookie jar) sending the allowed Origin and CSRF header. */
  client(): TestApiClient;
  /** Calls the runtime-facing internal API over its Unix socket (as the agent runtime would). */
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller chooses the response type
  internal<T = unknown>(method: "GET" | "POST", path: string, body?: unknown, bearer?: string): Promise<{ status: number; body: T }>;
  /** The runtime service token (only used by `claim`). */
  readonly runtimeToken: string;
  /** Direct SQL access for arranging/inspecting state. */
  sql: pg.Pool;
  /** Stops the control plane and boots a fresh one on the same database, data dir and port (a process restart). */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

export interface HarnessOptions {
  /** Start a real Redis so jobs are enqueued (default: queue disabled). */
  readonly redis?: boolean;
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

/** A database of its own, cloned from the migrated template of the shared container (see shared-postgres.ts); undefined when the suite runs without it. */
async function sharedDatabase(): Promise<{ postgres: TestPostgres; migrated: true } | undefined> {
  const adminUrl = process.env[SHARED_PG_ENV];
  if (!adminUrl) return undefined;
  const name = `h_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE_DB}`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return {
    migrated: true,
    postgres: {
      url: url.toString(),
      stop: async () => {
        const a = new pg.Client({ connectionString: adminUrl });
        await a.connect();
        try {
          await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        } finally {
          await a.end();
        }
      },
    },
  };
}

/** Boots the real control plane against a throwaway Postgres (no Redis; the queue is disabled). */
export async function startHarness(extraEnv: Record<string, string> = {}, options: HarnessOptions = {}): Promise<Harness> {
  const shared = await sharedDatabase();
  const [postgres, redis] = await Promise.all([shared ? Promise.resolve(shared.postgres) : startPostgres(), options.redis ? startRedis() : Promise.resolve(undefined)]);
  const dataDir = mkdtempSync(join(tmpdir(), "nexus-it-"));
  const port = await freePort();
  const config = loadConfig({
    NEXUS_DATA: dataDir,
    NEXUS_CONTROL_PLANE_PORT: String(port),
    DATABASE_URL: postgres.url,
    REDIS_URL: redis?.url ?? "redis://127.0.0.1:1",
    NEXUS_ALLOWED_ORIGINS: `http://127.0.0.1:${String(port)},http://localhost:${String(port)}`,
    NEXUS_LOG_LEVEL: "silent",
    ...extraEnv,
  });
  if (!shared) {
    const { db, pool } = createDatabase(config.databaseUrl, { max: 2 });
    await migrateAndSeed(db);
    await pool.end();
  }
  let app = await createApp(config, { queue: redis !== undefined });
  await app.listen(config.port, config.host);
  const origin = `http://127.0.0.1:${String(port)}`;
  const sql = new pg.Pool({ connectionString: postgres.url, max: 2 });
  return {
    get app() {
      return app;
    },
    config,
    baseUrl: `${origin}/api`,
    origin,
    postgres,
    redis,
    dataDir,
    sql,
    runtimeToken: readFileSync(join(dataDir, RUNTIME_TOKEN_RELATIVE), "utf8").trim(),
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller chooses the response type
    internal: <T>(method: "GET" | "POST", path: string, body?: unknown, bearer?: string) =>
      new Promise<{ status: number; body: T }>((resolve, reject) => {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const req = httpRequest(
          {
            socketPath: join(dataDir, INTERNAL_SOCKET_RELATIVE),
            path: `${INTERNAL_API_BASE}${path}`,
            method,
            headers: { ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => {
              const text = Buffer.concat(chunks).toString("utf8");
              resolve({ status: res.statusCode ?? 0, body: (text ? JSON.parse(text) : undefined) as T });
            });
          },
        );
        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
      }),
    client: () => new TestApiClient(`${origin}/api`, { origin, csrf: true }),
    restart: async () => {
      await app.close();
      app = await createApp(config, { queue: redis !== undefined });
      await app.listen(config.port, config.host);
      // undici keeps sockets of the old server in its pool: a failed idempotent GET evicts them before the test's POSTs
      for (let i = 0; i < 4; i++) {
        try {
          if ((await fetch(`${origin}/api/health`)).status > 0) break;
        } catch {
          // stale pooled socket
        }
      }
    },
    stop: async () => {
      await sql.end();
      await app.close();
      await Promise.all([postgres.stop(), redis?.stop()]);
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
