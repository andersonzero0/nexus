import { join } from "node:path";
import type { RuntimeConfig } from "../../src/config.js";
import { startRuntimeWorker, type RuntimeWorker } from "../../src/worker/worker.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../../control-plane/test/helpers/app-harness.js";
import { createAgent, loggedInClient, scriptedProvider, submit } from "../../../control-plane/test/helpers/scenario.js";
import type { TestApiClient } from "@nexus/testkit";

let h: Harness;
let c: TestApiClient;
let worker: RuntimeWorker | undefined;

const runtimeConfig = (over: Partial<RuntimeConfig> = {}): RuntimeConfig => ({
  dataDir: h.dataDir, socketPath: join(h.dataDir, "run/control-plane-internal.sock"), tokenPath: join(h.dataDir, "secrets/runtime-service.token"), redisUrl: h.redis?.url ?? "",
  concurrency: 1, scriptedProvider: true, engine: "mastra", heartbeatIntervalMs: 200, scriptDir: join(process.cwd(), "../../packages/testkit/scripts"), scriptFile: undefined, logLevel: "silent", ...over,
});
const waitFor = async <T>(fn: () => Promise<T | undefined>, timeoutMs = 10_000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value !== undefined) return value;
    if (Date.now() >= end) throw new Error("timed out waiting for runtime state");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
});
afterAll(async () => { await worker?.close(); await h.stop(); });

describe("runtime cancellation (T072, SC-008)", () => {
  it("cancels an in-flight model request through the Redis control channel in under five seconds", async () => {
    worker = startRuntimeWorker(runtimeConfig({ scriptFile: join(process.cwd(), "../../packages/testkit/scripts/long-running.json") }), "cancel-test-runner");
    const provider = await scriptedProvider(c, "runtime-cancel");
    const agent = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    const id = await submit(c, agent.id, "wait a long time");
    await waitFor(async () => {
      const detail = await c.get<{ state: string }>(`/executions/${id}`);
      return detail.body.state === "running" ? detail.body : undefined;
    });
    const started = performance.now();
    await c.post(`/executions/${id}/cancel`);
    const terminal = await waitFor(async () => {
      const detail = await c.get<{ state: string }>(`/executions/${id}`);
      return detail.body.state === "cancelled" ? detail.body : undefined;
    }, 5_000);
    expect(terminal.state).toBe("cancelled");
    expect(performance.now() - started).toBeLessThan(5_000);
    await worker.close();
    worker = undefined;
  });
});
