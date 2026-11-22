import type { ConversationEvent } from "@nexus/contracts";
import { createConversation, getConversation, sendMessage, stopConversation, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const events = async (conversationId: string): Promise<ConversationEvent[]> =>
  (await t.h.sql.query<ConversationEvent>("SELECT type, seq, payload FROM nexus.conversation_events WHERE conversation_id = $1 ORDER BY seq", [conversationId])).rows;
const stateOf = async (id: string): Promise<string> => (await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [id])).rows[0]?.state ?? "";

describe("Stop (FR-016, SC-003)", () => {
  it("discards pending, returns their texts in order, cancels within 5 s and starts no next turn", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await sleep(150);
    await sendMessage(t.c, conv.conversation.id, "first thought");
    await sendMessage(t.c, conv.conversation.id, "second thought");
    const t0 = Date.now();
    const res = await stopConversation(t.c, conv.conversation.id);
    expect(res.discarded.map((m) => m.text)).toEqual(["first thought", "second thought"]);
    expect(res.turn?.id).toBe(conv.turn.id);
    for (let i = 0; i < 100 && !["cancelled", "completed", "failed"].includes(await stateOf(conv.turn.id)); i++) await sleep(50);
    expect(await stateOf(conv.turn.id)).toBe("cancelled");
    expect(Date.now() - t0).toBeLessThan(5000);

    const discarded = (await events(conv.conversation.id)).find((e) => e.type === "messages.discarded");
    expect(discarded?.payload).toMatchObject({ reason: "stopped" });
    expect((discarded?.payload as { messageIds: string[] }).messageIds).toHaveLength(2);
    const detail = await getConversation(t.c, conv.conversation.id);
    expect(detail).toMatchObject({ status: "idle", activeTurn: null, pending: [] });
    expect(await t.h.sql.query("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id = $1", [conv.conversation.id]).then((r) => Number((r.rows[0] as { n: string }).n))).toBe(1); // no next turn
    // no tool call began after Stop was requested
    const stopAt = (await t.h.sql.query<{ at: string }>("SELECT at FROM nexus.execution_events WHERE execution_id = $1 AND type = 'warning' AND payload->>'code' = 'CANCEL_REQUESTED'", [conv.turn.id])).rows[0]?.at;
    const late = await t.h.sql.query("SELECT 1 FROM nexus.tool_invocations WHERE execution_id = $1 AND requested_at > $2 AND status <> 'cancelled'", [conv.turn.id, stopAt ?? new Date().toISOString()]);
    expect(late.rowCount).toBe(0);
    // the same discarded messages never appear in a later transcript
    expect((await t.h.sql.query("SELECT 1 FROM nexus.transcript_entries WHERE content::text LIKE '%first thought%'")).rowCount).toBe(0);
  });

  it("is idempotent", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await sleep(150);
    await sendMessage(t.c, conv.conversation.id, "text");
    const one = await stopConversation(t.c, conv.conversation.id);
    const two = await stopConversation(t.c, conv.conversation.id);
    expect(one.discarded).toHaveLength(1);
    expect(two.discarded).toEqual([]);
    await waitForIdle(t.c, conv.conversation.id, 15_000);
    const three = await stopConversation(t.c, conv.conversation.id);
    expect(three).toEqual({ discarded: [], turn: null });
  });

  it("a message sent after Stop but before the turn ends is accepted as pending and starts the next turn normally", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await sleep(150);
    await stopConversation(t.c, conv.conversation.id);
    const sent = await sendMessage(t.c, conv.conversation.id, "after stop");
    // the turn may already be over; either way the message is delivered exactly once
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    const row = (await t.h.sql.query<{ status: string }>("SELECT status FROM nexus.conversation_messages WHERE id = $1", [sent.message.id])).rows[0];
    expect(row?.status).toBe("delivered");
  });

  it("with no active turn it still discards pending messages and returns their texts, turn null", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hi");
    await waitForIdle(t.c, conv.conversation.id);
    const id = crypto.randomUUID();
    await t.h.sql.query(
      "INSERT INTO nexus.conversation_messages (id, conversation_id, ordinal, client_message_id, text, status) VALUES ($1, $2, 2, gen_random_uuid(), 'stuck one', 'pending'), (gen_random_uuid(), $2, 3, gen_random_uuid(), 'stuck two', 'pending')",
      [id, conv.conversation.id],
    );
    const res = await stopConversation(t.c, conv.conversation.id);
    expect(res.discarded.map((m) => m.text)).toEqual(["stuck one", "stuck two"]);
    expect(res.turn).toBeNull();
    expect((await getConversation(t.c, conv.conversation.id)).pending).toEqual([]);
  });

  it("50 runs of Stop racing the turn's own end: no deadlock, no aborted transaction, nothing lost or stuck", async () => {
    const agent = await t.agent();
    const outcomes: string[] = [];
    const errors: string[] = [];
    const run = async (i: number): Promise<void> => {
      const conv = await createConversation(t.c, agent.id, `script:chat-basic race ${String(i)}`);
      await sleep(5 + (i % 7) * 12); // sweep the stop across the lifetime of a very short turn
      const text = `late ${String(i)}`;
      const sent = await t.c.post(`/conversations/${conv.conversation.id}/messages`, { text, clientMessageId: crypto.randomUUID() });
      const [stopped] = await Promise.all([t.c.post<{ discarded: Array<{ text: string }>; turn: { state: string } | null }>(`/conversations/${conv.conversation.id}/stop`)]);
      if (sent.status >= 500 || stopped.status >= 500) errors.push(`${String(i)}: send ${String(sent.status)} stop ${String(stopped.status)} ${stopped.text.slice(0, 120)}`);
      await waitForIdle(t.c, conv.conversation.id, 30_000);
      const rows = (await t.h.sql.query<{ status: string }>("SELECT status FROM nexus.conversation_messages WHERE conversation_id = $1 AND text = $2", [conv.conversation.id, text])).rows;
      // each run ends either "cancelled with the text returned", or "ended, then the text was delivered": never pending forever
      const returned = stopped.body.discarded.some((m) => m.text === text);
      outcomes.push(rows.length === 0 ? "not stored" : returned ? (rows[0]?.status === "discarded" ? "returned" : "inconsistent") : rows[0]?.status === "delivered" ? "delivered" : `other:${rows[0]?.status ?? ""}`);
    };
    for (let batch = 0; batch < 5; batch++) await Promise.all(Array.from({ length: 10 }, (_, k) => run(batch * 10 + k)));
    expect(errors).toEqual([]);
    expect(outcomes.filter((o) => o === "inconsistent" || o.startsWith("other:"))).toEqual([]);
    expect(await t.h.sql.query("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id IS NOT NULL AND state NOT IN ('completed','failed','cancelled','interrupted')").then((r) => Number((r.rows[0] as { n: string }).n))).toBe(0);
  }, 180_000);
});
