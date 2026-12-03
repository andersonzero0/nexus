import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { environment: "node", globalSetup: ["test/helpers/shared-postgres.ts"], include: ["test/integration/**/*.test.ts"], passWithNoTests: true, testTimeout: 120_000, hookTimeout: 120_000 },
});
