import { join } from "node:path";
import { createConversation, getConversation, listTurns, sendMessage, type TestApiClient } from "@nexus/testkit";
import type { TranscriptEntry } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../../../control-plane/test/helpers/conversation-harness.js";
import { submit } from "../../../control-plane/test/helpers/scenario.js";
import { ScriptedEngine } from "../../src/engine/scripted/scripted-engine.js";
import type { EngineRequest, EngineResult, ReasoningEngine } from "../../src/engine/port.js";
import { ExecutionGateway, GatewayClient } from "../../src/gateway-client/client.js";
import { StepLoop } from "../../src/step-loop/step-loop.js";

let t: ConversationHarness;
let client: GatewayClient;
let c: TestApiClient;

beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime(); // this test IS the runtime
  c = t.c;
  client = new GatewayClient(join(t.h.dataDir, "run/control-plane-internal.sock"));
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

/** Wraps an engine: keeps what the model was shown, and lets a test act between two steps. */
class Probe implements ReasoningEngine {
  readonly kind = "probe";
  readonly requests: EngineRequest[] = [];
  constructor(private readonly inner: ReasoningEngine, private readonly before: (call: number) => Promise<void> = () => Promise.resolve()) {}
  async step(req: EngineRequest): Promise<EngineResult> {
    this.requests.push({ ...req, messages: structuredClone([...req.messages]) }); // the loop keeps appending to its own array
    await this.before(this.requests.length);
    return this.inner.step(req);
  }
}
const usage = { inputTokens: 5, outputTokens: 1 };
const clock = { name: "clock.now", input: { timezone: "UTC" } };
const roles = (r: EngineRequest | undefined): string[] => (r?.messages ?? []).map((m) => m.role);
const textOf = (e: TranscriptEntry | undefined): string => (e?.content ?? []).map((b) => (b.type === "text" ? b.text : `[${b.type}]`)).join("");

async function run(executionId: string, engine: ReasoningEngine, over: { gateway?: (g: ExecutionGateway) => ExecutionGateway } = {}): Promise<{ gateway: ExecutionGateway }> {
  const bundle = await client.claim(executionId, "rt-inbox", "start", t.h.runtimeToken);
  const gateway = client.forExecution(executionId, bundle.executionToken, "rt-inbox");
  await new StepLoop({ bundle, gateway: over.gateway ? over.gateway(gateway) : gateway, engine, control: new AbortController().signal }).run();
  return { gateway };
}
const state = async (id: string): Promise<{ state: string; error: { code: string } | null }> =>
  (await t.h.sql.query<{ state: string; error: { code: string } | null }>("SELECT state, error FROM nexus.executions WHERE id = $1", [id])).rows[0] ?? { state: "", error: null };

describe("StepLoop inbox (spec 003, runtime-gateway §5)", () => {
  it("takes pending messages after the previous step's tool results and before the next model step", async () => {
    const agent = await t.agent();
    const conv = await createConversation(c, agent.id, "script:ignored hello");
    let sentOnce = false;
    const engine = new Probe(
      new ScriptedEngine({ name: "inbox", turns: [{ text: "checking", toolCalls: [clock], usage }, { text: "saw: {{lastUser}}", toolCalls: [], stopReason: "end_turn", usage }] }),
      async (call) => { if (call === 1 && !sentOnce) { sentOnce = true; expect((await sendMessageDuringStep(conv.conversation.id)).message.status).toBe("pending"); } },
    );
    await run(conv.turn.id, engine);

    expect(engine.requests).toHaveLength(2);
    // assistant(tool_calls) → tool(results) → user(injected), which every provider accepts
    expect(roles(engine.requests[1]).slice(-3)).toEqual(["assistant", "tool", "user"]);
    expect(textOf(engine.requests[1]?.messages.at(-1))).toBe("also check store D");
    expect(await state(conv.turn.id)).toMatchObject({ state: "completed" });
    const turn = (await listTurns(c, conv.conversation.id)).turns[0];
    const reply = turn?.events.filter((e) => e["type"] === "agent.message").map((e) => (e["payload"] as { text: string }).text).at(-1);
    expect(reply).toBe("saw: also check store D");
    const delivered = (await getConversation(c, conv.conversation.id)).pending;
    expect(delivered).toEqual([]);

    async function sendMessageDuringStep(id: string) {
      return sendMessage(c, id, "also check store D");
    }
  });

  it("never calls /inbox for a task, and not when nothing is pending", async () => {
    const agent = await t.agent();
    const task = await submit(c, agent.id, "plain task");
    const calls: string[] = [];
    await run(task, new Probe(new ScriptedEngine({ name: "t", turns: [{ text: "done", toolCalls: [], stopReason: "end_turn", usage }] })), {
      gateway: (g) => new Proxy(g, { get: (target, prop, receiver) => { if (prop === "deliverInbox") calls.push("inbox"); return Reflect.get(target, prop, receiver) as unknown; } }),
    });
    expect(calls).toEqual([]);
    const conv = await createConversation(c, agent.id, "script:ignored quiet");
    const spy: string[] = [];
    await run(conv.turn.id, new Probe(new ScriptedEngine({ name: "c", turns: [{ text: "hi", toolCalls: [], stopReason: "end_turn", usage }] })), {
      gateway: (g) => new Proxy(g, { get: (target, prop, receiver) => { if (prop === "deliverInbox") spy.push("inbox"); return Reflect.get(target, prop, receiver) as unknown; } }),
    });
    expect(spy).toEqual([]); // heartbeat said nothing is pending
  });

  it("a VERSION_CONFLICT fails the turn with RUNTIME_ERROR", async () => {
    const agent = await t.agent();
    const conv = await createConversation(c, agent.id, "script:ignored conflict");
    let bumped = false;
    const engine = new Probe(
      new ScriptedEngine({ name: "conflict", turns: [{ text: "checking", toolCalls: [clock], usage }, { text: "unreachable", toolCalls: [], stopReason: "end_turn", usage }] }),
      async (call) => {
        if (call !== 1 || bumped) return;
        bumped = true;
        await sendMessage(c, conv.conversation.id, "pending now");
      },
    );
    await run(conv.turn.id, engine, {
      // a second writer moves the transcript between the loop's last append and its inbox call
      gateway: (g) => new Proxy(g, { get: (target, prop, receiver) => {
        if (prop === "deliverInbox") return async (req: { expectedVersion: number; stepIndex: number }) => target.deliverInbox({ ...req, expectedVersion: req.expectedVersion - 1 });
        return Reflect.get(target, prop, receiver) as unknown;
      } }),
    });
    expect(engine.requests).toHaveLength(1); // the model was not asked again
    expect(await state(conv.turn.id)).toMatchObject({ state: "failed", error: { code: "RUNTIME_ERROR" } });
  });
});
