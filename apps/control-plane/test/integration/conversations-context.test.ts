import type { ClaimBundle, ConversationEvent, Handoff, Problem } from "@nexus/contracts";
import { createConversation, getConversation, listTurns, resumeConversation, sendMessage, sendMessageRaw, stopConversation, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const events = async (conversationId: string): Promise<ConversationEvent[]> =>
  (await t.h.sql.query<ConversationEvent>("SELECT type, seq, payload FROM nexus.conversation_events WHERE conversation_id = $1 ORDER BY seq", [conversationId])).rows;
const messageCount = async (id: string): Promise<number> => Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.conversation_messages WHERE conversation_id = $1", [id])).rows[0]?.n);
/** What the (scripted) provider reported for the last reply step of the conversation. */
async function reportedUsage(conversationId: string): Promise<number> {
  const r = await t.h.sql.query<{ usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number } }>(
    `SELECT s.usage FROM nexus.execution_steps s JOIN nexus.executions e ON e.id = s.execution_id
      WHERE e.conversation_id = $1 AND e.turn_kind = 'reply' ORDER BY e.turn_number DESC, s.index DESC LIMIT 1`, [conversationId]);
  const u = r.rows[0]?.usage;
  return (u?.inputTokens ?? 0) + (u?.cacheReadTokens ?? 0) + (u?.outputTokens ?? 0);
}
const problem = (r: { body: unknown }): Problem & { context?: Record<string, number | null> } => r.body as Problem & { context?: Record<string, number | null> };
async function claim(turnId: string): Promise<ClaimBundle> {
  const r = await t.h.internal<ClaimBundle>("POST", `/executions/${turnId}/claim`, { runnerId: "context-test", jobKind: "start" }, t.h.runtimeToken);
  expect(r.status).toBe(200);
  return r.body;
}

describe("context meter, refusal and overflow (spec 003, FR-028, SC-008)", () => {
  it("tracks the provider's usage within 5 points, suggests a handoff from 60 %, then refuses a send that would not fit", async () => {
    const agent = await t.agent({ modelId: "scripted-small" }); // window 2,000, reported by the provider
    const conv = await createConversation(t.c, agent.id, "script:chat-long hello");
    const id = conv.conversation.id;
    let detail = await waitForIdle(t.c, id);
    let suggested = false;
    for (let reply = 1; reply <= 8; reply++) {
      expect(detail.meter.windowTokens).toBe(2_000);
      expect(detail.meter.windowSource).toBe("provider");
      expect(detail.meter.limitTokens).toBe(2_000);
      const expected = (await reportedUsage(id)) / 2_000;
      expect(Math.abs((detail.meter.share ?? -1) - expected)).toBeLessThanOrEqual(0.05);
      expect(detail.meter.suggestHandoff).toBe((detail.meter.share ?? 0) >= 0.6);
      if (detail.meter.suggestHandoff) {
        suggested = true;
        expect(detail.canSend).toBe(true); // replies still run after the suggestion
      }
      if (reply < 8) {
        await sendMessage(t.c, id, `next ${String(reply)}`);
        detail = await waitForIdle(t.c, id);
      }
    }
    expect(suggested).toBe(true);
    expect(detail.meter.measuredModelId).toBe("scripted-small");

    // the 9th reply: its first step's long text pushes the second request past the window → rejected after an assistant entry
    await sendMessage(t.c, id, "go on");
    detail = await waitForIdle(t.c, id);
    const turns = (await listTurns(t.c, id)).turns.sort((a, b) => a.number - b.number);
    const last = turns.at(-1);
    expect(last).toMatchObject({ state: "failed", excludedFromContext: false });
    const ended = (await events(id)).filter((e) => e.type === "turn.ended").at(-1)?.payload as { error?: { code: string } };
    expect(ended.error?.code).toBe("CONTEXT_WINDOW_EXCEEDED");
    expect(detail.meter.share).toBeGreaterThanOrEqual(1); // context_tokens = max(previous, limit)

    // the next send is refused, nothing stored
    const stored = await messageCount(id);
    const refused = await sendMessageRaw(t.c, id, "and more");
    expect(refused.status).toBe(409);
    expect(problem(refused).code).toBe("CONTEXT_WINDOW_EXCEEDED");
    expect(problem(refused).context).toMatchObject({ windowTokens: 2_000, limitTokens: 2_000 });
    expect(problem(refused).context?.["usedTokens"]).toBeGreaterThanOrEqual(2_000);
    expect(problem(refused).context?.["estimateTokens"]).toBeGreaterThan(0);
    expect(await messageCount(id)).toBe(stored);
  }, 120_000);

  it("shows tokens only, with no suggestion and no refusal, when the window is unknown", async () => {
    const agent = await t.agent({ modelId: "scripted-nowindow" });
    const conv = await createConversation(t.c, agent.id, "script:chat-long hello");
    const detail = await waitForIdle(t.c, conv.conversation.id);
    expect(detail.meter).toMatchObject({ windowTokens: null, windowSource: null, limitTokens: null, share: null, suggestHandoff: false });
    expect(detail.meter.usedTokens).toBeGreaterThan(0);
    expect((await sendMessageRaw(t.c, conv.conversation.id, "another")).status).toBe(202);
  });

  it("a provider rejection before any output excludes the turn, restores the texts and leaves later claims clean", async () => {
    const agent = await t.agent({ modelId: "scripted-nowindow" });
    const conv = await createConversation(t.c, agent.id, "script:chat-too-long a very long first message");
    const id = conv.conversation.id;
    await waitForIdle(t.c, id);
    const turn = (await listTurns(t.c, id)).turns[0];
    expect(turn).toMatchObject({ state: "failed", excludedFromContext: true });
    const rejected = (await events(id)).find((e) => e.type === "turn.rejected");
    expect(rejected?.payload).toMatchObject({ turnId: turn?.id, code: "CONTEXT_WINDOW_EXCEEDED", messageIds: [conv.message.id] });
    expect((await events(id)).some((e) => e.type === "turn.ended")).toBe(true);
    // the rejected message is not handed over again
    expect((await getConversation(t.c, id)).pending).toEqual([]);

    await t.stopRuntime();
    const next = await sendMessage(t.c, id, "script:chat-basic hi");
    const bundle = await claim(next.turn?.id ?? "");
    const shown = bundle.transcript.map((e) => e.content.map((c) => (c.type === "text" ? c.text : "")).join("")).join("\n");
    expect(shown).not.toContain("a very long first message");
    t.startRuntime();
  }, 120_000);

  it("a handoff turn counts in the conversation's cost", async () => {
    const agent = await t.agent();
    await t.c.patch(`/providers/${t.provider.id}/models/scripted-1/pricing`, { inputPerMTok: 1, outputPerMTok: 2 });
    const conv = await createConversation(t.c, agent.id, "script:chat-long hello");
    const before = (await waitForIdle(t.c, conv.conversation.id)).meter;
    const started = await t.c.post<Handoff>(`/conversations/${conv.conversation.id}/handoffs`, { mode: "agent" });
    expect(started.status).toBe(202);
    for (let i = 0; i < 200; i++) {
      const h = await t.c.get<Handoff>(`/conversations/${conv.conversation.id}/handoffs/${started.body.id}`);
      if (h.body.status === "ready") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const after = (await getConversation(t.c, conv.conversation.id)).meter;
    expect(after.costUsd).toBeGreaterThan(before.costUsd);
    expect(after.usedTokens).toBe(before.usedTokens); // the handoff turn does not change what the conversation holds
    expect(after.costPartial).toBe(false);
  }, 60_000);

  it("a turn that ends with waiting messages that would not fit starts nothing, says why, refuses Resume, and Stop returns the texts", async () => {
    const agent = await t.agent({ modelId: "scripted-small" });
    // build up the context first (each reply takes 700 ms: the last one is still running when the waiting message arrives)
    const conv = await createConversation(t.c, agent.id, "script:chat-long-slow hello");
    const id = conv.conversation.id;
    await waitForIdle(t.c, id);
    for (let i = 1; i <= 5; i++) {
      await sendMessage(t.c, id, `next ${String(i)}`);
      await waitForIdle(t.c, id);
    }
    const used = (await getConversation(t.c, id)).meter.usedTokens;
    // a running reply (its answer will grow the context by about 200 tokens) and a waiting message that fits NOW but not after that answer
    const running = await sendMessage(t.c, id, "keep going");
    expect(running.turn).not.toBeNull();
    await new Promise((r) => setTimeout(r, 250)); // past the first step boundary: the message cannot be injected any more
    const big = "x".repeat((2_000 - used - 100) * 4);
    expect((await sendMessageRaw(t.c, id, big)).status).toBe(202);
    for (let i = 0; i < 200 && (await getConversation(t.c, id)).activeTurn !== null; i++) await new Promise((r) => setTimeout(r, 50));
    const detail = await getConversation(t.c, id);
    expect(detail.activeTurn).toBeNull(); // nothing started
    expect(detail.pending.length).toBeGreaterThan(0); // the messages are kept
    const note = (await events(id)).filter((e) => e.type === "note.added").at(-1)?.payload as { kind: string; code?: string };
    expect(note).toMatchObject({ kind: "continue_blocked", code: "CONTEXT_WINDOW_EXCEEDED" });
    const resumed = await resumeConversation(t.c, id);
    expect(resumed.status).toBe(409);
    expect(problem(resumed).code).toBe("CONTEXT_WINDOW_EXCEEDED");
    const stopped = await stopConversation(t.c, id);
    expect(stopped.discarded.map((d) => d.text)).toEqual(detail.pending.map((p) => p.text));
  }, 120_000);

  it("a new conversation whose agent instructions alone exceed the window is rejected by the provider and its text restored", async () => {
    const agent = await t.agent({ modelId: "scripted-small", instructions: "y".repeat(10_000) });
    // the platform cannot see the agent's instructions in the size of a message: the provider rejects the first step
    const c = await createConversation(t.c, agent.id, "script:chat-basic hi");
    await waitForIdle(t.c, c.conversation.id);
    expect((await events(c.conversation.id)).find((e) => e.type === "turn.rejected")?.payload).toMatchObject({ code: "CONTEXT_WINDOW_EXCEEDED" });
  }, 60_000);

  it("meter.measuredModelId stays the model that produced the usage until the next reply", async () => {
    const agent = await t.agent({ modelId: "scripted-1" });
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hi");
    await waitForIdle(t.c, conv.conversation.id);
    expect((await getConversation(t.c, conv.conversation.id)).meter.measuredModelId).toBe("scripted-1");
    expect((await t.c.patch(`/agents/${agent.id}`, { ifVersion: agent.version, modelId: "scripted-small" })).status).toBe(200);
    const after = await getConversation(t.c, conv.conversation.id);
    expect(after.meter.measuredModelId).toBe("scripted-1");
    expect(after.meter.windowTokens).toBe(2_000); // the window is the NEW model's
  }, 60_000);
});
