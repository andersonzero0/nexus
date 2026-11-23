import { PROMPT_TEST_TIMEOUT_MS, PromptTestJobSchema, PROMPT_TESTS_QUEUE, type PromptTestBundle, type PromptTestResultRequest } from "@nexus/contracts";
import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { RuntimeConfig } from "../config.js";
import { engineFor } from "../engine/factory.js";
import { EngineAbortedError, type ReasoningEngine } from "../engine/port.js";
import type { GatewayClient } from "../gateway-client/client.js";

type Engine = Pick<ReasoningEngine, "step">;

/**
 * Runs ONE prompt Test (spec 004, FR-021): a single model step with the bundle's system text, tools and one user entry. It never touches
 * the tool gateway: proposed tool calls are only reported back, and the control plane labels them read-only. Pure so it can be tested
 * with a stub engine and a stub client.
 */
export async function runPromptTest(
  bundle: PromptTestBundle,
  engine: Engine,
  post: (body: PromptTestResultRequest) => Promise<void>,
  timeoutMs: number = bundle.timeoutMs,
): Promise<void> {
  const started = Date.now();
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const r = await engine.step({
      modelId: bundle.model.modelId,
      system: bundle.system,
      messages: bundle.transcript,
      tools: bundle.tools.map((t) => ({ key: t.key, description: t.description, inputSchema: t.inputSchema })),
      settings: bundle.model.settings,
      signal,
    });
    await post({
      outcome: "done",
      text: r.text,
      toolCalls: r.toolCalls.map((c) => ({ name: c.name, input: c.input })),
      usage: { inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens },
      durationMs: Date.now() - started,
    });
  } catch (error: unknown) {
    const timedOut = error instanceof EngineAbortedError || signal.aborted;
    const code = timedOut ? "TIMEOUT" : ((error as { code?: unknown }).code && typeof (error as { code?: unknown }).code === "string" ? ((error as { code: string }).code) : "MODEL_ERROR");
    await post({ outcome: "failed", error: { code, message: timedOut ? "The model did not answer in time" : error instanceof Error ? error.message.slice(0, 500) : "The model call failed" } });
  }
}

/** Second BullMQ worker (concurrency 2, no stalled retries): claims a Test, runs one step, posts the result. */
export function startPromptTestWorker(config: RuntimeConfig, connection: Redis, client: GatewayClient, serviceToken: string, runnerId: string): Worker {
  return new Worker(PROMPT_TESTS_QUEUE, async (job: Job) => {
    const { testId } = PromptTestJobSchema.parse(job.data);
    const bundle = await client.claimPromptTest(testId, runnerId, serviceToken);
    let engine: Engine;
    try {
      engine = engineFor({ model: { ...bundle.model, contextWindow: null }, transcript: bundle.transcript, execution: { task: bundle.transcript[0]?.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("") ?? "" } }, config);
    } catch (error: unknown) {
      await client.postPromptTestResult(testId, bundle.testToken, { outcome: "failed", error: { code: "RUNTIME_ERROR", message: error instanceof Error ? error.message : "The model engine could not be started" } });
      return;
    }
    await runPromptTest(bundle, engine, (body) => client.postPromptTestResult(testId, bundle.testToken, body), Math.min(bundle.timeoutMs, PROMPT_TEST_TIMEOUT_MS));
  }, { connection, concurrency: 2, maxStalledCount: 0 });
}
