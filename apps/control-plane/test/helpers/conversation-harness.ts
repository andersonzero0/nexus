import { join } from "node:path";
import { INTERNAL_SOCKET_RELATIVE, RUNTIME_TOKEN_RELATIVE } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { startRuntimeWorker, type RuntimeWorker } from "../../../agent-runtime/src/worker/worker.js";
import { startHarness, type Harness } from "./app-harness.js";
import { createAgent, loggedInClient, scriptedProvider } from "./scenario.js";

export interface ConversationHarness {
  readonly h: Harness;
  readonly c: TestApiClient;
  readonly provider: Awaited<ReturnType<typeof scriptedProvider>>;
  /** Stops the real agent runtime worker (the control plane keeps running): turns stay queued until `startRuntime()`. */
  stopRuntime(): Promise<void>;
  startRuntime(): void;
  agent(over?: Record<string, unknown>): ReturnType<typeof createAgent>;
  stop(): Promise<void>;
}

export const SCRIPT_DIR = join(import.meta.dirname, "../../../../packages/testkit/scripts");

/**
 * The real control plane + the real agent-runtime worker (BullMQ, StepLoop, scripted engine) on throwaway Postgres/Redis:
 * a turn is dispatched, claimed and run exactly as in production, so conversation behaviour is tested end to end without a model.
 */
export async function startConversationHarness(extraEnv: Record<string, string> = {}): Promise<ConversationHarness> {
  const h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1", ...extraEnv }, { redis: true });
  const c = await loggedInClient(h);
  const provider = await scriptedProvider(c);
  let runtime: RuntimeWorker | undefined;
  const startRuntime = (): void => {
    runtime ??= startRuntimeWorker(
      {
        dataDir: h.dataDir,
        socketPath: join(h.dataDir, INTERNAL_SOCKET_RELATIVE),
        tokenPath: join(h.dataDir, RUNTIME_TOKEN_RELATIVE),
        redisUrl: h.redis?.url ?? "",
        concurrency: 3,
        scriptedProvider: true,
        engine: "mastra",
        heartbeatIntervalMs: 200,
        scriptDir: SCRIPT_DIR,
        scriptFile: undefined,
        logLevel: "silent",
      },
      `test-runner-${Math.random().toString(36).slice(2, 8)}`,
    );
  };
  startRuntime();
  return {
    h,
    c,
    provider,
    startRuntime,
    stopRuntime: async () => {
      await runtime?.close();
      runtime = undefined;
    },
    agent: (over = {}) => createAgent(c, provider, over),
    stop: async () => {
      await runtime?.close();
      await h.stop();
    },
  };
}
