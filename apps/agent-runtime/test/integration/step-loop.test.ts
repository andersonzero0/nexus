import { join } from "node:path";
import type { ClaimBundle } from "@nexus/contracts";
import type { RuntimeConfig } from "../../src/config.js";
import { ScriptedEngine } from "../../src/engine/scripted/scripted-engine.js";
import { GatewayClient, GatewayError } from "../../src/gateway-client/client.js";
import { StepLoop } from "../../src/step-loop/step-loop.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../../control-plane/test/helpers/app-harness.js";
import { createAgent, loggedInClient, scriptedProvider, submit } from "../../../control-plane/test/helpers/scenario.js";
import type { TestApiClient } from "@nexus/testkit";

let h: Harness;
let c: TestApiClient;

const runtimeConfig = (over: Partial<RuntimeConfig> = {}): RuntimeConfig => ({
  dataDir: h.dataDir, socketPath: join(h.dataDir, "run/control-plane-internal.sock"), tokenPath: join(h.dataDir, "secrets/runtime-service.token"), redisUrl: h.redis?.url ?? "",
  concurrency: 1, scriptedProvider: true, engine: "mastra", heartbeatIntervalMs: 200, scriptDir: join(process.cwd(), "../../packages/testkit/scripts"), scriptFile: undefined, logLevel: "silent", ...over,
});

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
});
afterAll(async () => { await h.stop(); });

describe("StepLoop (T071)", () => {
  it("claims, checkpoints tool calls/results, reports capped retries, and finishes through the real internal API", async () => {
    const provider = await scriptedProvider(c, "runtime-loop");
    const agent = await createAgent(c, provider, { toolKeys: ["clock.now", "calculator.evaluate"] });
    const id = await submit(c, agent.id, "calculate and tell the time");
    const client = new GatewayClient(runtimeConfig().socketPath);
    const bundle = await client.claim(id, "step-loop-test", "start", h.runtimeToken);
    const gateway = client.forExecution(id, bundle.executionToken, "step-loop-test");
    const delays: number[] = [];
    const engine = new ScriptedEngine({ name: "retry-and-tools", turns: [
      { error: { code: "OVERLOADED", message: "try later", status: 529 }, toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } },
      { error: { code: "OVERLOADED", message: "try later", status: 529 }, toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } },
      { error: { code: "OVERLOADED", message: "try later", status: 529 }, toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } },
      { text: "I will use tools.", toolCalls: [{ name: "calculator.evaluate", input: { expression: "0.17 * 2340" } }, { name: "clock.now", input: { timezone: "UTC" } }], usage: { inputTokens: 10, outputTokens: 2 } },
      { text: "17% of 2340 is 397.8.", toolCalls: [], stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 2 } },
    ] });
    await new StepLoop({ bundle, gateway, engine, control: new AbortController().signal, sleep: (ms) => { delays.push(ms); return Promise.resolve(); } }).run();
    const detail = await c.get<{ state: string; result: string }>(`/executions/${id}`);
    const events = await c.get<Array<{ type: string }>>(`/executions/${id}/events`);
    const tools = await c.get<Array<{ status: string }>>(`/executions/${id}/tool-invocations`);
    expect(detail.body).toMatchObject({ state: "completed", result: "17% of 2340 is 397.8." });
    expect(delays).toEqual([1000, 2000, 4000]);
    expect(events.body.filter((event) => event.type === "model.retry_scheduled")).toHaveLength(3);
    expect(tools.body).toHaveLength(2);
    expect(tools.body.every((tool) => tool.status === "succeeded")).toBe(true);
  });

  it("rejects an obsolete transcript checkpoint with VERSION_CONFLICT", async () => {
    const provider = await scriptedProvider(c, "runtime-conflict");
    const agent = await createAgent(c, provider);
    const id = await submit(c, agent.id);
    const client = new GatewayClient(runtimeConfig().socketPath);
    const bundle: ClaimBundle = await client.claim(id, "checkpoint-test", "start", h.runtimeToken);
    const gateway = client.forExecution(id, bundle.executionToken, "checkpoint-test");
    await gateway.appendTranscript(bundle.execution.transcriptVersion, [{ role: "assistant", content: [{ type: "text", text: "first" }] }]);
    await expect(gateway.appendTranscript(bundle.execution.transcriptVersion, [{ role: "assistant", content: [{ type: "text", text: "stale" }] }])).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" } satisfies Partial<GatewayError>);
  });
});
