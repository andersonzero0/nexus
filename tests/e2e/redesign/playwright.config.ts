import { defineConfig } from "@playwright/test";
import { E2E_API_PORT, E2E_ENV, E2E_WEB_PORT, REPO_ROOT } from "../env.ts";

/**
 * Redesign suite (spec 002): own database, data dir, Redis db and ports, selected with `NEXUS_E2E_SUITE=redesign`
 * (set by `pnpm test:e2e:redesign`). The us1–us5 suite never sees this data and vice versa.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  // Real containers on a shared host: one retry absorbs a slow dev-server compile or container start without hiding a real failure (two in a row fail).
  retries: 1,
  timeout: 120_000,
  reporter: [["list"]],
  globalSetup: "../global-setup.ts",
  use: { baseURL: `http://127.0.0.1:${E2E_WEB_PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: [
    { command: "pnpm --filter @nexus/control-plane dev", url: `http://127.0.0.1:${E2E_API_PORT}/api/health`, reuseExistingServer: false, env: E2E_ENV, timeout: 120_000, cwd: REPO_ROOT },
    { command: "pnpm --filter @nexus/web dev", url: `http://127.0.0.1:${E2E_WEB_PORT}`, reuseExistingServer: false, env: E2E_ENV, timeout: 120_000, cwd: REPO_ROOT },
  ],
});
