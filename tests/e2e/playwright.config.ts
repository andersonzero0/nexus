import { defineConfig } from "@playwright/test";
import { E2E_API_PORT, E2E_ENV, E2E_WEB_PORT, REPO_ROOT } from "./env.ts";

/**
 * Isolated stack (own DB, data dir, ports; scripted provider; no network, no paid key).
 * Prerequisites: `pnpm infra:up`. `pnpm test:e2e` runs prepare.ts first (fresh database), then this config.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  testIgnore: ["redesign/**"],
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  reporter: [["list"]],
  globalSetup: "./global-setup.ts",
  use: { baseURL: `http://127.0.0.1:${E2E_WEB_PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: [
    { command: "pnpm --filter @nexus/control-plane dev", url: `http://127.0.0.1:${E2E_API_PORT}/api/health`, reuseExistingServer: false, env: E2E_ENV, timeout: 120_000, cwd: REPO_ROOT },
    { command: "pnpm --filter @nexus/web dev", url: `http://127.0.0.1:${E2E_WEB_PORT}`, reuseExistingServer: false, env: E2E_ENV, timeout: 120_000, cwd: REPO_ROOT },
  ],
});
