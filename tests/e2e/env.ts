import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Scripts always run from the repository root (pnpm root scripts), under both Node ESM and Playwright CJS.
const root = process.cwd();
if (existsSync(resolve(root, ".env"))) process.loadEnvFile(resolve(root, ".env"));

const dev = process.env;
const db = new URL(dev["DATABASE_URL"] ?? "postgres://nexus:change-me-postgres@127.0.0.1:55432/nexus");
export const E2E_DB_NAME = "nexus_e2e";
db.pathname = `/${E2E_DB_NAME}`;
const redis = new URL(dev["REDIS_URL"] ?? "redis://127.0.0.1:56379");
redis.pathname = "/1";

export const E2E_WEB_PORT = "7710";
export const E2E_API_PORT = "7711";
export const E2E_DATA_DIR = resolve(root, "tests/e2e/.data");

/** Isolated stack for E2E: own database, Redis db 1, data dir and ports; the dev instance is never touched. */
export const E2E_ENV: Record<string, string> = {
  DATABASE_URL: db.toString(),
  REDIS_URL: redis.toString(),
  NEXUS_DATA: E2E_DATA_DIR,
  NEXUS_WEB_PORT: E2E_WEB_PORT,
  NEXUS_CONTROL_PLANE_PORT: E2E_API_PORT,
  NEXUS_ALLOWED_ORIGINS: `http://127.0.0.1:${E2E_WEB_PORT}`,
  NEXUS_DEV_SCRIPTED_PROVIDER: "1",
  NEXUS_LOG_LEVEL: "warn",
};
export const ADMIN_DATABASE_URL = (() => {
  const u = new URL(db.toString());
  u.pathname = "/postgres";
  return u.toString();
})();
export const POSTGRES_CONTAINER = dev["NEXUS_E2E_POSTGRES_CONTAINER"] ?? "nexus-core-postgres-1";
export { root as REPO_ROOT };
