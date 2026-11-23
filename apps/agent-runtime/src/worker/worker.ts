import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { EXECUTIONS_QUEUE_NAME, ExecutionJobSchema, type ExecutionJob } from "@nexus/contracts";
import { Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import type { RuntimeConfig } from "../config.js";
import { engineFor } from "../engine/factory.js";
import { GatewayClient } from "../gateway-client/client.js";
import { StepLoop } from "../step-loop/step-loop.js";
import { startHeartbeat } from "./heartbeat.js";
import { startPromptTestWorker } from "./prompt-test-worker.js";
import { subscribeExecutionControl } from "./control-channel.js";

export interface RuntimeWorker {
  close(): Promise<void>;
}

/** Creates the only runtime worker. BullMQ never retries a stalled job; control plane recovery owns that decision. */
export function startRuntimeWorker(config: RuntimeConfig, runnerId = `${hostname()}:${String(process.pid)}`): RuntimeWorker {
  const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const gatewayClient = new GatewayClient(config.socketPath);
  const serviceToken = readFileSync(config.tokenPath, "utf8").trim();
  const worker = new Worker<ExecutionJob>(EXECUTIONS_QUEUE_NAME, async (job: Job<ExecutionJob>) => {
    const parsed = ExecutionJobSchema.parse(job.data);
    const bundle = await gatewayClient.claim(parsed.executionId, runnerId, parsed.kind, serviceToken);
    const gateway = gatewayClient.forExecution(bundle.execution.id, bundle.executionToken, runnerId);
    const controls = await subscribeExecutionControl(config.redisUrl, bundle.execution.id);
    const local = new AbortController();
    const forward = (): void => { local.abort(); };
    controls.signal.addEventListener("abort", forward, { once: true });
    const stopHeartbeat = startHeartbeat(gateway, config.heartbeatIntervalMs, local.signal, (control) => {
      if (control.cancel) local.abort();
    });
    try {
      let engine: ReturnType<typeof engineFor>;
      try {
        engine = engineFor(bundle, config);
      } catch (error: unknown) {
        // A claimed execution must never be left `initializing` because its engine could not be built.
        await gateway.finish({ outcome: "failed", error: { code: "RUNTIME_ERROR", message: error instanceof Error ? error.message : "The model engine could not be started" } });
        return;
      }
      await new StepLoop({ bundle, gateway, engine, control: local.signal }).run();
    } finally {
      stopHeartbeat();
      controls.signal.removeEventListener("abort", forward);
      controls.close();
    }
  }, { connection, concurrency: config.concurrency, maxStalledCount: 0 });
  // Spec 004: prompt Tests run on their own queue and never reach the tool gateway
  const promptTests = startPromptTestWorker(config, connection, gatewayClient, serviceToken, runnerId);
  return { close: async () => { await worker.close(); await promptTests.close(); await connection.quit(); } };
}
