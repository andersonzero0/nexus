import type { ClaimBundle, ConversationEvent } from "@nexus/contracts";
import { createConversation, getConversation, listTurns, sendMessage, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";

// FR-029 / US6: a reply that hits its step, time or spend limit ends failed LIMIT_REACHED; the next send starts a reply with fresh limits
// and the whole conversation (the sealed limited turn included).

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const events = async (id: string): Promise<ConversationEvent[]> =>
  (await t.h.sql.query<ConversationEvent>("SELECT type, seq, payload FROM nexus.conversation_events WHERE conversation_id = $1 ORDER BY seq", [id])).rows;
const texts = (b: ClaimBundle): string[] => b.transcript.map((e) => e.content.map((c) => (c.type === "text" ? c.text : c.type === "tool_result" ? JSON.stringify(c.content) : `[${c.type}]`)).join(""));

describe("limits inside a conversation", () => {
  it("a reply that reaches its step limit ends failed LIMIT_REACHED, and the next send starts a fresh reply with the full conversation", async () => {
    const agent = await t.agent({ limits: { maxSteps: 2, maxDurationS: 600, maxSpendUsd: null } });
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    const id = conv.conversation.id;
    await waitForIdle(t.c, id, 30_000);

    const first = (await listTurns(t.c, id)).turns[0];
    expect(first?.state).toBe("failed");
    const ended = (await events(id)).find((e) => e.type === "turn.ended");
    expect(ended?.payload).toMatchObject({ turnId: conv.turn.id, state: "failed", error: { code: "LIMIT_REACHED" } });
    // the turn that stopped is sealed: no assistant tool call without a result
    const entries = (await t.h.sql.query<{ role: string }>("SELECT role FROM nexus.transcript_entries WHERE execution_id = $1 ORDER BY version", [conv.turn.id])).rows.map((r) => r.role);
    expect(entries.at(-1)).not.toBe("assistant");

    // the next send is a new reply with fresh limits; what it is shown is the whole conversation
    await t.stopRuntime();
    const next = await sendMessage(t.c, id, "script:chat-multistep keep going");
    expect(next.turn?.number).toBe(2);
    const claim = await t.h.internal<ClaimBundle>("POST", `/executions/${next.turn?.id ?? ""}/claim`, { runnerId: "limits-test", jobKind: "start" }, t.h.runtimeToken);
    expect(claim.status).toBe(200);
    const shown = texts(claim.body).join("\n");
    expect(shown).toContain("script:chat-multistep go"); // the first turn
    expect(shown).toContain("Step 1: checking the clock."); // what the limited turn managed to do
    expect(shown).toContain("keep going");
    const limits = (await t.h.sql.query<{ limits: { maxSteps: number }; step_count: number }>("SELECT limits, step_count FROM nexus.executions WHERE id = $1", [next.turn?.id])).rows[0];
    expect(limits).toMatchObject({ limits: { maxSteps: 2 }, step_count: 0 }); // fresh counters
    t.startRuntime();
  }, 120_000);

  it("the time limit works the same way", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep slow"); // each step takes 500 ms
    // the reply has been running for longer than the agent allows (30 minutes by default): move its start back while it works
    for (let i = 0; i < 100; i++) {
      const updated = await t.h.sql.query("UPDATE nexus.executions SET started_at = now() - interval '2 hours' WHERE id = $1 AND state = 'running' RETURNING id", [conv.turn.id]);
      if (updated.rowCount === 1) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    const ended = (await events(conv.conversation.id)).find((e) => e.type === "turn.ended");
    expect(ended?.payload).toMatchObject({ state: "failed", error: { code: "LIMIT_REACHED" } });
    expect((await getConversation(t.c, conv.conversation.id)).canSend).toBe(true);
  }, 60_000);

  it("the spend limit works the same way", async () => {
    await t.c.patch(`/providers/${t.provider.id}/models/scripted-1/pricing`, { inputPerMTok: 1_000, outputPerMTok: 1_000 });
    const agent = await t.agent({ limits: { maxSteps: 25, maxDurationS: 600, maxSpendUsd: 0.001 } });
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep spend");
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    const ended = (await events(conv.conversation.id)).find((e) => e.type === "turn.ended");
    expect(ended?.payload).toMatchObject({ state: "failed", error: { code: "LIMIT_REACHED" } });
  }, 60_000);
});
