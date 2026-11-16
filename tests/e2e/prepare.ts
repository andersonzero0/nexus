// Creates a fresh, isolated E2E database and data dir, then migrates it. Run before `playwright test`.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { E2E_DATA_DIR, E2E_DB_NAME, E2E_ENV, POSTGRES_CONTAINER, REPO_ROOT } from "./env.ts";

const psql = (sql: string): void => {
  execFileSync("docker", ["exec", POSTGRES_CONTAINER, "psql", "-U", "nexus", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql], { stdio: "inherit" });
};

rmSync(E2E_DATA_DIR, { recursive: true, force: true });
mkdirSync(E2E_DATA_DIR, { recursive: true });
psql(`DROP DATABASE IF EXISTS ${E2E_DB_NAME} WITH (FORCE)`);
psql(`CREATE DATABASE ${E2E_DB_NAME}`);
execFileSync("pnpm", ["--filter", "@nexus/control-plane", "db:migrate"], { cwd: REPO_ROOT, stdio: "inherit", env: { ...process.env, ...E2E_ENV } });
