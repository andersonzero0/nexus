import { defineConfig } from "vitest/config";

// Cross-cutting suites that boot the real control plane: tests/security and tests/perf.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/security/**/*.test.ts", "tests/perf/**/*.test.ts"],
    passWithNoTests: true,
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
