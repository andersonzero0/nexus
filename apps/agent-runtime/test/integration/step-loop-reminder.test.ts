import { join } from "node:path";
import type { ClaimBundle } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import type { Script } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../../control-plane/test/helpers/app-harness.js";
import { createAgent, loggedInClient, scriptedProvider, submit } from "../../../control-plane/test/helpers/scenario.js";
import { ScriptedEngine } from "../../src/engine/scripted/scripted-engine.js";
import { GatewayClient } from "../../src/gateway-client/client.js";
import { StepLoop } from "../../src/step-loop/step-loop.js";

let h: Harness;
let c: TestApiClient;
beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
});
afterAll(async () => { await h.stop(); });

const socket = (): string => join(h.dataDir, "run/control-plane-internal.sock");

/** Claims a task and runs the real StepLoop with a scripted engine; `mutate` can change the bundle (e.g. switch reminders off). */
async function play(turns: Script["turns"], mutate: (b: ClaimBundle) => ClaimBundle = (b) => b) {
  const provider = await scriptedProvider(c, `loop-${Math.random().toString(36).slice(2, 6)}`);
  const agent = await createAgent(c, provider, { toolKeys: ["clock.now", "calculator.evaluate"] });
  const id = await submit(c, agent.id, "work");
  const client = new GatewayClient(socket());
  const bundle = mutate(await client.claim(id, "reminder-loop", "start", h.runtimeToken));
  const gateway = client.forExecution(id, bundle.executionToken, "reminder-loop");
  let reminders = 0;
  const original = gateway.requestReminder.bind(gateway);
  gateway.requestReminder = async (req) => { reminders += 1; return original(req); };
  await new StepLoop({ bundle, gateway, engine: new ScriptedEngine({ name: "t", turns }), control: new AbortController().signal }).run();
  const detail = (await c.get<{ state: string; result: string }>(`/executions/${id}`)).body;
  const events = (await c.get<Array<{ type: string }>>(`/executions/${id}/events`)).body;
  return { detail, events, reminders, id };
}

const failingCall = { text: "calc", toolCalls: [{ name: "calculator.evaluate", input: { expression: "1/" } }], usage: { inputTokens: 1, outputTokens: 1 } };
const okCall = { text: "calc", toolCalls: [{ name: "calculator.evaluate", input: { expression: "1+1" } }], usage: { inputTokens: 1, outputTokens: 1 } };
const end = (text: string) => ({ text, toolCalls: [], stopReason: "end_turn" as const, usage: { inputTokens: 1, outputTokens: 1 } });

describe("StepLoop reminder (runtime-gateway §4)", () => {
  it("on end_turn after a failed call it asks for the reminder once, appends the entry and continues", async () => {
    const r = await play([failingCall, end("gave up"), { ...okCall, requireInTranscript: ["Platform note: your last action failed"] }, end("recovered")]);
    expect(r.reminders).toBe(1);
    expect(r.detail).toMatchObject({ state: "completed", result: "recovered" });
    expect(r.events.filter((e) => e.type === "platform.reminder")).toHaveLength(1);
  });

  it("when the last call succeeded it never asks and finishes completed as today", async () => {
    const r = await play([failingCall, okCall, end("all good")]);
    expect(r.detail).toMatchObject({ state: "completed", result: "all good" });
    expect(r.reminders).toBe(0);
    expect(r.events.filter((e) => e.type === "platform.reminder")).toEqual([]);
  });

  it("a run without any tool call never needs one", async () => {
    const r = await play([end("hello")]);
    expect(r.reminders).toBe(0);
    expect(r.detail.state).toBe("completed");
  });

  it("never asks when the bundle did not enable reminders, or when the model ended on max_tokens or a refusal", async () => {
    const off = await play([failingCall, end("gave up")], (b) => ({ ...b, agent: { ...b.agent, reminders: false } }));
    expect(off.reminders).toBe(0);
    expect(off.detail).toMatchObject({ state: "completed", result: "gave up" });
    const absent = await play([failingCall, end("gave up")], (b) => ({ ...b, agent: { id: b.agent.id, name: b.agent.name, instructions: b.agent.instructions, memoryItems: [] } }));
    expect(absent.reminders).toBe(0);
    const capped = await play([failingCall, { text: "cut off", toolCalls: [], stopReason: "max_tokens" as const, usage: { inputTokens: 1, outputTokens: 1 } }]);
    expect(capped.reminders).toBe(0);
    const refused = await play([failingCall, { text: "no", toolCalls: [], stopReason: "refusal" as const, usage: { inputTokens: 1, outputTokens: 1 } }]);
    expect(refused.reminders).toBe(0);
  });

  it("at most one reminder per run, even if the model ends on a failure again", async () => {
    const r = await play([failingCall, end("first end"), failingCall, end("second end")]);
    expect(r.reminders).toBe(2); // the loop asks again, the control plane answers {sent: false}
    expect(r.events.filter((e) => e.type === "platform.reminder")).toHaveLength(1);
    expect(r.detail).toMatchObject({ state: "completed", result: "second end" });
  });
});

describe("addedTools (runtime-gateway §4, R14)", () => {
  it("tools a successful tools.find returns are offered from the next engine step, once", async () => {
    const provider = await scriptedProvider(c, `added-${Math.random().toString(36).slice(2, 6)}`);
    const agent = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    const id = await submit(c, agent.id, "work");
    const client = new GatewayClient(socket());
    const bundle = await client.claim(id, "added-loop", "start", h.runtimeToken);
    const gateway = client.forExecution(id, bundle.executionToken, "added-loop");
    const extra = { key: "calculator.evaluate", description: "Calculates.", inputSchema: { type: "object", properties: { expression: { type: "string" } } }, kind: "global" as const };
    const original = gateway.callTool.bind(gateway);
    gateway.callTool = async (req, signal) => {
      const r = await original(req, signal);
      return req.toolKey === "clock.now" && r.status === "succeeded" ? { ...r, addedTools: [extra, extra] } : r;
    };
    const seen: string[][] = [];
    const engine = new ScriptedEngine({ name: "added", turns: [
      { text: "go", toolCalls: [{ name: "clock.now", input: {} }], usage: { inputTokens: 1, outputTokens: 1 } },
      { requireTools: ["clock.now", "calculator.evaluate"], text: "now with more", toolCalls: [], stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } },
    ] });
    const step = engine.step.bind(engine);
    engine.step = (req) => { seen.push(req.tools.map((t) => t.key)); return step(req); };
    await new StepLoop({ bundle, gateway, engine, control: new AbortController().signal }).run();
    expect(seen).toEqual([["clock.now"], ["clock.now", "calculator.evaluate"]]); // deduplicated, offered from the next step
    expect((await c.get<{ state: string }>(`/executions/${id}`)).body.state).toBe("completed");
  });
});
