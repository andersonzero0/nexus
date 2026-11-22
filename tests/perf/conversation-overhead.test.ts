import { createConversation, sendMessage, TestWsClient, waitForIdle, type TestApiClient } from "../../packages/testkit/src/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../../apps/control-plane/test/helpers/conversation-harness.js";

/**
 * SC-001: the platform's own overhead of a plain reply — from the owner's send to the end of the reply being visible on the conversation
 * topic, with the scripted provider (no model time, no delay) — is at most 1 s at p95 over at least 50 sends. This is the whole path the
 * product adds around a model call: validation, the turn's execution, the queue, claim, steps, the terminal transaction, the live topic.
 */
const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(xs.length * 0.95) - 1)] ?? Number.NaN;

let t: ConversationHarness;
let c: TestApiClient;
beforeAll(async () => {
  t = await startConversationHarness();
  c = t.c;
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

describe("SC-001: platform overhead of a plain reply", () => {
  it("send → reply visible on the topic ≤ 1 s at p95 over 50 sends", async () => {
    const agent = await t.agent();
    const conv = await createConversation(c, agent.id, "script:chat-basic first");
    await waitForIdle(c, conv.conversation.id, 30_000);
    const ws = new TestWsClient(`ws://127.0.0.1:${String(t.h.config.port)}/api/ws`, { cookie: c.sessionCookie ?? "", origin: t.h.origin });
    await ws.opened;
    ws.send({ op: "subscribe", id: "perf", topic: `conversation:${conv.conversation.id}`, afterSeq: 0 });
    await ws.waitFor((f) => f["op"] === "backfill_complete", 10_000);

    const latencies: number[] = [];
    for (let i = 0; i < 55; i++) {
      const started = performance.now();
      const sent = await sendMessage(c, conv.conversation.id, `message ${String(i)}`);
      const turnId = sent.turn?.id ?? "";
      await ws.waitFor((f) => f["op"] === "event" && JSON.stringify(f["event"] ?? f).includes('"turn.ended"') && JSON.stringify(f["event"] ?? f).includes(turnId), 10_000);
      latencies.push(performance.now() - started);
    }
    ws.close();
    expect(latencies.length).toBeGreaterThanOrEqual(50);
    // the first sends warm up the runtime's connection; the budget is a steady-state one but the warm-up is included in the measurement
    console.info(`SC-001 send→reply p95 ${p95(latencies).toFixed(1)} ms (median ${[...latencies].sort((a, b) => a - b)[Math.floor(latencies.length / 2)]?.toFixed(1) ?? "?"} ms, max ${Math.max(...latencies).toFixed(1)} ms)`);
    expect(p95(latencies)).toBeLessThanOrEqual(1000);
  }, 180_000);
});
