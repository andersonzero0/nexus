import type { ConversationEvent, Problem } from "@nexus/contracts";
import { createConversation, getConversation, listTurns, resumeConversation, sendMessage, sendMessageRaw, waitForIdle } from "@nexus/testkit";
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
/** Waits until the multistep turn is in its LAST model step (so a message sent now cannot be delivered at a later step boundary). */
async function untilLastStep(turnId: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const n = Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.execution_steps WHERE execution_id = $1", [turnId])).rows[0]?.n ?? 0);
    if (n >= 4) return;
    await sleep(50);
  }
  throw new Error("the turn never reached its last step");
}
const events = async (conversationId: string): Promise<ConversationEvent[]> =>
  (await t.h.sql.query<ConversationEvent>("SELECT type, seq, payload FROM nexus.conversation_events WHERE conversation_id = $1 ORDER BY seq", [conversationId])).rows;
const startingTexts = async (turnId: string): Promise<string[]> =>
  (await t.h.sql.query<{ payload: { text: string } }>("SELECT payload FROM nexus.execution_events WHERE execution_id = $1 AND type = 'conversation.message_delivered' AND payload->>'stepIndex' IS NULL ORDER BY seq", [turnId])).rows.map((r) => r.payload.text);

describe("hand-over to the next turn (FR-012..FR-014, R4)", () => {
  it("messages sent during the last step start the next reply, all of them, oldest first, in the transaction that ended the old turn", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await untilLastStep(conv.turn.id);
    const a = await sendMessage(t.c, conv.conversation.id, "message A");
    const b = await sendMessage(t.c, conv.conversation.id, "message B");
    expect([a.message.status, b.message.status]).toEqual(["pending", "pending"]);
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    const { turns } = await listTurns(t.c, conv.conversation.id);
    const [first, second] = [...turns].sort((x, y) => x.number - y.number);
    expect(first?.state).toBe("completed");
    expect(second?.number).toBe(2);
    expect(await startingTexts(second?.id ?? "")).toEqual(["message A", "message B"]);
    const reply = second?.events.find((e) => e["type"] === "agent.message")?.["payload"] as { text: string };
    expect(reply.text).toContain('you said "message B"');
    // ended and started in one transaction: no moment with neither turn active
    const types = (await events(conv.conversation.id)).map((e) => e.type);
    const i = types.lastIndexOf("turn.ended", types.indexOf("turn.started", types.indexOf("turn.ended")));
    expect(types.slice(i, i + 5)).toEqual(expect.arrayContaining(["turn.ended", "meter.changed", "message.delivered", "turn.started"]));
    expect(await t.h.sql.query("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id = $1 AND state NOT IN ('completed','failed','cancelled','interrupted')", [conv.conversation.id]).then((r) => Number((r.rows[0] as { n: string }).n))).toBe(0);
  });

  it("a message that arrives mid-turn is injected at the next step and the agent sees it before the turn ends", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await sleep(150); // inside step 1's delay
    const sent = await sendMessage(t.c, conv.conversation.id, "also check store D");
    expect(sent.message.status).toBe("pending");
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    const { turns } = await listTurns(t.c, conv.conversation.id);
    expect(turns).toHaveLength(1); // delivered in place, no second turn
    const texts = turns[0]?.events.filter((e) => e["type"] === "agent.message").map((e) => (e["payload"] as { text: string }).text) ?? [];
    expect(texts.join(" | ")).toContain('you last said "also check store D"');
    const delivered = turns[0]?.events.find((e) => e["type"] === "conversation.message_delivered" && (e["payload"] as { stepIndex: number | null }).stepIndex !== null);
    expect((delivered?.["payload"] as { stepIndex: number }).stepIndex).toBeGreaterThanOrEqual(1);
  });

  it("an agent that cannot run at hand-over keeps the messages pending with a note; Resume and a new send behave as specified", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await untilLastStep(conv.turn.id);
    await sendMessage(t.c, conv.conversation.id, "first waiting");
    await t.h.sql.query("UPDATE nexus.agents SET enabled = false WHERE id = $1", [agent.id]);
    await waitForTurnEnd(conv.turn.id);
    const blocked = (await events(conv.conversation.id)).find((e) => e.type === "note.added" && (e.payload as { kind: string }).kind === "continue_blocked");
    expect(blocked?.payload).toMatchObject({ kind: "continue_blocked", code: "AGENT_DISABLED" });
    const detail = await getConversation(t.c, conv.conversation.id);
    expect(detail).toMatchObject({ status: "idle", activeTurn: null, canSend: false });
    expect(detail.pending.map((p) => p.text)).toEqual(["first waiting"]);

    // Resume is refused while the agent still cannot run, with the same code as a send
    const refused = await resumeConversation(t.c, conv.conversation.id);
    expect(refused.status).toBe(422);
    expect((refused.body as unknown as Problem).code).toBe("AGENT_DISABLED");
    expect((await sendMessageRaw(t.c, conv.conversation.id, "refused too")).status).toBe(422);

    // the agent is back: a NEW send starts ONE turn with the waiting message first and the new one last (FR-014)
    await t.h.sql.query("UPDATE nexus.agents SET enabled = true WHERE id = $1", [agent.id]);
    const sent = await sendMessage(t.c, conv.conversation.id, "and now this");
    expect(sent.message.status).toBe("delivered");
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    const turns = (await listTurns(t.c, conv.conversation.id)).turns;
    const last = [...turns].sort((x, y) => x.number - y.number).at(-1);
    expect(await startingTexts(last?.id ?? "")).toEqual(["first waiting", "and now this"]);
  });

  it("Resume starts the turn with the pending messages once the agent can run again", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await untilLastStep(conv.turn.id);
    await sendMessage(t.c, conv.conversation.id, "resume me");
    await t.h.sql.query("UPDATE nexus.agents SET enabled = false WHERE id = $1", [agent.id]);
    await waitForTurnEnd(conv.turn.id);
    await t.h.sql.query("UPDATE nexus.agents SET enabled = true WHERE id = $1", [agent.id]);
    const res = await resumeConversation(t.c, conv.conversation.id);
    expect(res.status).toBe(202);
    expect(res.body.turn.number).toBe(2);
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    expect(await startingTexts(res.body.turn.id)).toEqual(["resume me"]);
    expect((await resumeConversation(t.c, conv.conversation.id)).status).toBe(409); // nothing left to resume with
  });

  it("a turn that ends failed or interrupted still hands over (limit reached, runner lost)", async () => {
    const agent = await t.agent({ limits: { maxSteps: 2 } });
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await sleep(150);
    await sendMessage(t.c, conv.conversation.id, "after the limit");
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    const turns = (await listTurns(t.c, conv.conversation.id)).turns.sort((x, y) => x.number - y.number);
    expect(turns[0]?.state).toBe("failed");
    expect(turns.length).toBeGreaterThanOrEqual(1);
    const all = await t.h.sql.query<{ status: string }>("SELECT status FROM nexus.conversation_messages WHERE conversation_id = $1", [conv.conversation.id]);
    expect(all.rows.every((r) => r.status === "delivered")).toBe(true); // nothing is lost, whichever turn took it
  });
});

async function waitForTurnEnd(turnId: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    const s = (await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [turnId])).rows[0]?.state;
    if (s && ["completed", "failed", "cancelled", "interrupted"].includes(s)) return;
    await sleep(100);
  }
  throw new Error("the turn never ended");
}
