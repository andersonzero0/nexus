import { defineConfig } from "@playwright/test";
import { REPO_ROOT } from "../e2e/env.ts";

// Canvas performance (spec 002, SC-007 / SC-011). Only the web app runs (the PRODUCTION build, served by `vite preview`: that is what people
// use, and React's development mode is several times slower); every API response is fulfilled by the test, so no control plane is needed.
const PORT = 7730;
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${String(PORT)}`, viewport: { width: 1440, height: 900 } },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: { command: `pnpm --filter @nexus/web exec vite build && pnpm --filter @nexus/web exec vite preview --host 127.0.0.1 --port ${String(PORT)} --strictPort`, url: `http://127.0.0.1:${String(PORT)}`, reuseExistingServer: false, env: { NEXUS_WEB_PORT: String(PORT), NEXUS_CONTROL_PLANE_PORT: "7739" }, timeout: 240_000, cwd: REPO_ROOT },
});
