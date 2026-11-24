import { join } from "node:path";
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

async function play(turns: Script["turns"]) {
  const provider = await scriptedProvider(c, `repeat-${Math.random().toString(36).slice(2, 6)}`);
  const agent = await createAgent(c, provider, { toolKeys: ["clock.now", "calculator.evaluate"] });
  const id = await submit(c, agent.id, "work");
  const client = new GatewayClient(join(h.dataDir, "run/control-plane-internal.sock"));
  const bundle = await client.claim(id, "repeat-loop", "start", h.runtimeToken);
  const gateway = client.forExecution(id, bundle.executionToken, "repeat-loop");
  await new StepLoop({ bundle, gateway, engine: new ScriptedEngine({ name: "t", turns }), control: new AbortController().signal }).run();
  const detail = (await c.get<{ state: string; result: string | null; error: { code: string; message: string } | null }>(`/executions/${id}`)).body;
  const events = (await c.get<Array<{ type: string; payload: Record<string, unknown> }>>(`/executions/${id}/events`)).body;
  return { detail, events };
}

const usage = { inputTokens: 1, outputTokens: 1 };
const same = { text: "again", toolCalls: [{ name: "calculator.evaluate", input: { expression: "1+1" } }], usage };
const other = { text: "different", toolCalls: [{ name: "calculator.evaluate", input: { expression: "2+2" } }], usage };
const end = (text: string) => ({ text, toolCalls: [], stopReason: "end_turn" as const, usage });
const NOTE = "Platform note: you asked for the same thing 3 times";

describe("StepLoop repeat guard", () => {
  it("tells the model at the 3rd identical step, and ends the run with REPEATED_CALLS at the 6th", async () => {
    const r = await play([same, same, same, { ...same, requireInTranscript: [NOTE] }, same, same, end("never reached")]);
    expect(r.detail.state).toBe("failed");
    expect(r.detail.error).toMatchObject({ code: "REPEATED_CALLS" });
    expect(r.events.filter((e) => e.type === "execution.error").map((e) => e.payload["code"])).toEqual(["REPEATED_CALLS"]);
  });

  it("a run that changes what it asks for is left alone", async () => {
    const r = await play([same, same, other, same, same, other, end("done")]);
    expect(r.detail).toMatchObject({ state: "completed", result: "done" });
    expect(r.events.filter((e) => e.type === "execution.error")).toEqual([]);
  });
});
