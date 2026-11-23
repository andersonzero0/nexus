import { join } from "node:path";
import type { ApprovalRequest, ExecutionDetail } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../../control-plane/src/infra/crypto/crypto.service.js";
import { startHarness, type Harness } from "../../../control-plane/test/helpers/app-harness.js";
import { FakeEnvAgent } from "../../../control-plane/test/helpers/fake-env-agent.js";
import { FakeRuntime } from "../../../control-plane/test/helpers/fake-runtime.js";
import { createAgent, loggedInClient, scriptedProvider, submit } from "../../../control-plane/test/helpers/scenario.js";
import { ScriptedEngine } from "../../src/engine/scripted/scripted-engine.js";
import type { EngineRequest, EngineResult, ReasoningEngine } from "../../src/engine/port.js";
import { GatewayClient } from "../../src/gateway-client/client.js";
import { StepLoop } from "../../src/step-loop/step-loop.js";

/** T191 — the runtime side of approvals: suspend on `pending_approval`, resume from a `continue` claim, replay by idempotency key. */

let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let envAgent: FakeEnvAgent;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let agentId: string;
let client: GatewayClient;

/** Wraps an engine and keeps every request, so a test can assert what the model was shown. */
class RecordingEngine implements ReasoningEngine {
  readonly kind = "recording";
  readonly requests: EngineRequest[] = [];
  constructor(private readonly inner: ReasoningEngine) {}
  step(req: EngineRequest): Promise<EngineResult> {
    this.requests.push({ ...req, messages: structuredClone([...req.messages]) }); // the StepLoop keeps appending to its own array
    return this.inner.step(req);
  }
}

const usage = { inputTokens: 5, outputTokens: 1 };
const run = async (id: string, jobKind: "start" | "continue", engine: ReasoningEngine): Promise<void> => {
  const bundle = await client.claim(id, `rt-${jobKind}`, jobKind, h.runtimeToken);
  await new StepLoop({ bundle, gateway: client.forExecution(id, bundle.executionToken, `rt-${jobKind}`), engine, control: new AbortController().signal }).run();
};
const state = async (id: string): Promise<ExecutionDetail> => (await c.get<ExecutionDetail>(`/executions/${id}`)).body;
const pending = async (id: string): Promise<ApprovalRequest[]> => (await c.get<ApprovalRequest[]>(`/approvals?status=pending&executionId=${id}`)).body;
const lastToolResults = (req: EngineRequest): string[] => {
  const last = req.messages[req.messages.length - 1];
  return last?.role === "tool" ? last.content.flatMap((b) => (b.type === "tool_result" ? [b.content.map((p) => (p.type === "text" ? p.text : "")).join("")] : [])) : [];
};
const reset = async (): Promise<void> => {
  await h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
  await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
  envAgent.hits.length = 0;
};

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  client = new GatewayClient(join(h.dataDir, "run/control-plane-internal.sock"));
  envAgent = new FakeEnvAgent();
  await envAgent.start();
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  rt.endpoints = { envAgentUrl: envAgent.url, streamUrl: "http://127.0.0.1:1" };
  const crypto = h.app.get<CryptoService>(CRYPTO);
  env = await seedRunningDesktopEnvironment(h.sql, { name: "resume-env", seal: (p) => crypto.encrypt(p) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  agentId = (await createAgent(c, await scriptedProvider(c), { toolKeys: ["desktop.mouse", "clock.now"] })).id;
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
  expect((await c.post("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true })).status).toBe(201);
}, 180_000);
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (envAgent as FakeEnvAgent | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

const click = { name: "desktop.mouse", input: { action: "click", x: 7, y: 8 } };

describe("StepLoop suspend and resume around approvals (T191)", () => {
  it("suspends on a pending approval without calling the model again, then resumes and finishes after approval", async () => {
    await reset();
    const id = await submit(c, agentId, "click the button");
    const first = new RecordingEngine(new ScriptedEngine({ name: "first", turns: [{ text: "Clicking.", toolCalls: [click], usage }, { text: "unreachable", toolCalls: [], stopReason: "end_turn", usage }] }));
    await run(id, "start", first);

    expect(first.requests).toHaveLength(1); // suspended instead of asking the model for a second turn
    expect(await state(id)).toMatchObject({ state: "waiting_for_approval", activity: "waiting_for_approval" });
    expect(envAgent.inputHits()).toHaveLength(0);
    const [req] = await pending(id);
    expect(req).toMatchObject({ operation: "desktop.mouse", status: "pending" });

    expect((await c.post(`/approvals/${req?.id ?? ""}/approve`, {})).status).toBe(200);
    expect(await state(id)).toMatchObject({ state: "running" });
    expect(envAgent.inputHits()).toHaveLength(1);

    const second = new RecordingEngine(new ScriptedEngine({ name: "second", turns: [{ text: "Done: clicked.", toolCalls: [], stopReason: "end_turn", usage }] }));
    await run(id, "continue", second);
    // the model sees the approved call's real result, in the same turn the call was made
    expect(second.requests).toHaveLength(1);
    expect(lastToolResults(second.requests[0] as EngineRequest)).toEqual(["ok: click"]);
    expect(await state(id)).toMatchObject({ state: "completed", result: "Done: clicked." });
    expect(envAgent.inputHits()).toHaveLength(1); // replay did not click again
    const steps = (await c.get<Array<{ index: number }>>(`/executions/${id}/steps`)).body.map((s) => s.index);
    expect(steps).toEqual([0, 1]); // the resumed run continued after step 0 instead of restarting it
  });

  it("a rejection reaches the model as a tool error, and the run carries on", async () => {
    await reset();
    const id = await submit(c, agentId);
    await run(id, "start", new ScriptedEngine({ name: "rej", turns: [{ text: "", toolCalls: [click], usage }] }));
    const [req] = await pending(id);
    await c.post(`/approvals/${req?.id ?? ""}/reject`, { note: "no thanks" });

    const second = new RecordingEngine(new ScriptedEngine({ name: "rej2", turns: [
      { text: "Understood, I will not click.", toolCalls: [], stopReason: "end_turn", usage },
      // spec 004: ending right after a denial earns one platform note (reminders are on by default); the model answers it
      { requireInTranscript: ["Platform note: the owner denied that action"], text: "I did not click: the owner said no, so that is not done.", toolCalls: [], stopReason: "end_turn", usage },
    ] }));
    await run(id, "continue", second);
    expect(lastToolResults(second.requests[0] as EngineRequest)).toEqual(["DENIED: rejected by user"]);
    expect(second.requests).toHaveLength(2);
    expect(envAgent.inputHits()).toHaveLength(0);
    expect(await state(id)).toMatchObject({ state: "completed", result: "I did not click: the owner said no, so that is not done." });
  });

  it("parallel calls: finished ones are not re-run, and all results come back in ONE tool message after the decision", async () => {
    await reset();
    const id = await submit(c, agentId);
    const clock = { name: "clock.now", input: { timezone: "UTC" } };
    await run(id, "start", new ScriptedEngine({ name: "par", turns: [{ text: "", toolCalls: [clock, click], usage }] }));
    expect(await state(id)).toMatchObject({ state: "waiting_for_approval" });
    const [req] = await pending(id);
    await c.post(`/approvals/${req?.id ?? ""}/approve`, {});

    const second = new RecordingEngine(new ScriptedEngine({ name: "par2", turns: [{ text: "ok", toolCalls: [], stopReason: "end_turn", usage }] }));
    await run(id, "continue", second);
    const results = lastToolResults(second.requests[0] as EngineRequest);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatch(/UTC|\d{4}-\d{2}-\d{2}/);
    expect(results[1]).toBe("ok: click");
    expect(envAgent.inputHits()).toHaveLength(1);
    const clockRuns = (await h.sql.query("SELECT 1 FROM nexus.tool_invocations WHERE execution_id = $1 AND tool_key = 'clock.now'", [id])).rowCount;
    expect(clockRuns).toBe(1);
  });

  it("a continue run that finds the call still pending suspends again without finishing", async () => {
    await reset();
    const id = await submit(c, agentId);
    await run(id, "start", new ScriptedEngine({ name: "again", turns: [{ text: "", toolCalls: [click], usage }] }));
    // force a continuation while the request is still pending (e.g. a stray job)
    await h.sql.query("UPDATE nexus.executions SET state = 'running' WHERE id = $1", [id]);
    const engine = new RecordingEngine(new ScriptedEngine({ name: "again2", turns: [{ text: "should not be asked", toolCalls: [], stopReason: "end_turn", usage }] }));
    await run(id, "continue", engine);
    expect(engine.requests).toHaveLength(0);
    expect(await state(id)).toMatchObject({ state: "waiting_for_approval" });
    expect(await pending(id)).toHaveLength(1);
    expect(envAgent.inputHits()).toHaveLength(0);
  });

  it("a pause requested mid-run suspends at the next step boundary and a resumed run continues from there", async () => {
    await reset();
    const id = await submit(c, agentId);
    const gated: ReasoningEngine = {
      kind: "gated",
      step: async (req) => {
        // the user asks to pause while the model is thinking about step 0
        expect((await c.post(`/executions/${id}/pause`)).status).toBe(202);
        return new ScriptedEngine({ name: "p", turns: [{ text: "", toolCalls: [{ name: "clock.now", input: { timezone: "UTC" } }], usage }] }).step(req);
      },
    };
    await run(id, "start", gated);
    expect(await state(id)).toMatchObject({ state: "paused", pauseRequestedAt: expect.any(String) as string });
    expect((await c.get<Array<{ status: string }>>(`/executions/${id}/tool-invocations`)).body.map((t) => t.status)).toEqual(["succeeded"]);

    expect((await c.post(`/executions/${id}/resume`)).status).toBe(202);
    const second = new RecordingEngine(new ScriptedEngine({ name: "p2", turns: [{ text: "finished", toolCalls: [], stopReason: "end_turn", usage }] }));
    await run(id, "continue", second);
    expect(second.requests).toHaveLength(1);
    expect(await state(id)).toMatchObject({ state: "completed", result: "finished" });
  });
});
