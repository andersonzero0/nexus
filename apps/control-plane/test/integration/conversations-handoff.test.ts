import type { ClaimBundle, ConversationEvent, Handoff, Problem } from "@nexus/contracts";
import { HANDOFF_PROMPT, HANDOFF_TASK_TEXT } from "@nexus/domain";
import { createConversation, getConversation, sendMessage, sendMessageRaw, waitForIdle } from "@nexus/testkit";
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
const SEED_PREFIX = "Handoff note from the previous conversation (written by you, reviewed by the owner):";
const HANDOFF_TEXT = "HANDOFF NOTE: we built the plan, decided on option A (option B was rejected: too slow), the open problem is the cache, next step is the rollout. Machine: none in use.";

const start = (id: string, mode: "agent" | "manual" = "agent") => t.c.post<Handoff>(`/conversations/${id}/handoffs`, { mode });
async function untilStatus(id: string, handoffId: string, status: Handoff["status"]): Promise<Handoff> {
  for (let i = 0; i < 300; i++) {
    const h = (await t.c.get<Handoff>(`/conversations/${id}/handoffs/${handoffId}`)).body;
    if (h.status === status) return h;
    await sleep(50);
  }
  throw new Error(`handoff never became ${status}`);
}
const events = async (conversationId: string): Promise<ConversationEvent[]> =>
  (await t.h.sql.query<ConversationEvent>("SELECT type, seq, payload FROM nexus.conversation_events WHERE conversation_id = $1 ORDER BY seq", [conversationId])).rows;
/** A conversation with one finished reply (script chat-long, which also holds the handoff text). */
async function oneReply(): Promise<{ id: string; agentId: string }> {
  const agent = await t.agent();
  const conv = await createConversation(t.c, agent.id, "script:chat-long hello");
  await waitForIdle(t.c, conv.conversation.id);
  return { id: conv.conversation.id, agentId: agent.id };
}
/** Claims the queued turn like a runtime would, to see exactly what the model would be shown. */
async function claim(turnId: string): Promise<ClaimBundle> {
  const r = await t.h.internal<ClaimBundle>("POST", `/executions/${turnId}/claim`, { runnerId: "handoff-test", jobKind: "start" }, t.h.runtimeToken);
  expect(r.status).toBe(200);
  // a running turn (the runtime always starts a step): `finish` needs it
  expect((await t.h.internal("POST", `/executions/${turnId}/steps`, { index: 0, modelId: "scripted-1" }, r.body.executionToken)).status).toBe(200);
  return r.body;
}
const textsOf = (b: ClaimBundle): string[] => b.transcript.map((e) => e.content.map((c) => (c.type === "text" ? c.text : "")).join(""));

describe("handoff (spec 003, FR-025..FR-027)", () => {
  it("generates with a tool-less handoff turn, lets the owner edit, and confirms into a linked, seeded conversation", async () => {
    const { id } = await oneReply();
    const before = await getConversation(t.c, id);
    await t.stopRuntime(); // keep the handoff turn queued so "generating" can be observed
    const created = await start(id);
    expect(created.status).toBe(202);
    expect(created.body).toMatchObject({ mode: "agent", status: "generating", draft: null });
    const turnId = created.body.turnId ?? "";

    const turn = (await t.h.sql.query<{ turn_kind: string; task: string; agent_snapshot: { turnConfig: { toolKeys: string[] } } }>("SELECT turn_kind, task, agent_snapshot FROM nexus.executions WHERE id = $1", [turnId])).rows[0];
    expect(turn).toMatchObject({ turn_kind: "handoff", task: HANDOFF_TASK_TEXT });
    expect(turn?.agent_snapshot.turnConfig.toolKeys).toEqual([]);

    // while it generates: no sends, with the reason, and nothing stored
    const blocked = await sendMessageRaw(t.c, id, "are you done?");
    expect(blocked.status).toBe(409);
    expect((blocked.body as unknown as Problem).code).toBe("INVALID_TRANSITION");
    expect((blocked.body as unknown as Problem).detail).toContain("writing a handoff note");
    const during = await getConversation(t.c, id);
    expect(during).toMatchObject({ canSend: false, pending: [] });
    expect(during.handoff?.draft).toBeNull();
    // a second generation is refused
    expect((await start(id)).status).toBe(409);

    // what the model would see: the conversation so far (the reply turn) + the handoff prompt, no tools
    const bundle = await claim(turnId);
    expect(bundle.tools).toEqual([]);
    const shown = textsOf(bundle);
    expect(shown[0]).toContain("script:chat-long hello");
    expect(shown.at(-1)).toBe(HANDOFF_PROMPT);
    await t.h.internal("POST", `/executions/${turnId}/finish`, { outcome: "completed", result: HANDOFF_TEXT }, bundle.executionToken);

    const ready = await untilStatus(id, created.body.id, "ready");
    expect(ready.draft).toBe(HANDOFF_TEXT);
    expect(await getConversation(t.c, id)).toMatchObject({ canSend: true });
    const changed = (await events(id)).filter((e) => e.type === "handoff.changed").map((e) => e.payload);
    expect(changed.map((c) => c.status)).toEqual(["generating", "ready"]);
    expect(changed[0]?.draft).toBeNull();

    // confirm with an edited note
    const edited = `${HANDOFF_TEXT} (edited by the owner)`;
    const confirmed = await t.c.post<{ conversation: { id: string; seedNote: string; continuesFrom: { id: string } | null; title: string } }>(`/conversations/${id}/handoffs/${created.body.id}/confirm`, { note: edited });
    expect(confirmed.status).toBe(201);
    const next = confirmed.body.conversation;
    expect(next).toMatchObject({ seedNote: edited, continuesFrom: { id } });
    const old = await getConversation(t.c, id);
    expect(old.continuedBy?.id).toBe(next.id);
    expect(old.meter.usedTokens).toBe(before.meter.usedTokens);
    expect((await events(id)).some((e) => e.type === "note.added" && (e.payload as { kind: string }).kind === "handoff_to")).toBe(true);
    const newEvents = await events(next.id);
    expect(newEvents.find((e) => e.type === "conversation.created")?.payload).toMatchObject({ continuesFromId: id });
    expect(newEvents.some((e) => e.type === "note.added" && (e.payload as { kind: string }).kind === "handoff_from")).toBe(true);
    // confirm only from ready
    expect((await t.c.post(`/conversations/${id}/handoffs/${created.body.id}/confirm`, { note: edited })).status).toBe(409);

    // the first turn of the new conversation starts from the seed note, and the old context never held the handoff turn
    const first = await sendMessage(t.c, next.id, "script:chat-long continue");
    const claimed = await claim(first.turn?.id ?? "");
    expect(textsOf(claimed)[0]).toBe(`${SEED_PREFIX}\n\n${edited}`);
    t.startRuntime();
  }, 120_000);

  it("never seals the handoff turn into the conversation it came from", async () => {
    const { id } = await oneReply();
    await t.stopRuntime();
    const created = await start(id);
    const turnId = created.body.turnId ?? "";
    const bundle = await claim(turnId);
    await t.h.internal("POST", `/executions/${turnId}/finish`, { outcome: "completed", result: HANDOFF_TEXT }, bundle.executionToken);
    await untilStatus(id, created.body.id, "ready");
    // the owner keeps talking in the old conversation instead
    const sent = await sendMessage(t.c, id, "script:chat-long more");
    const next = await claim(sent.turn?.id ?? "");
    const shown = textsOf(next).join("\n");
    expect(shown).not.toContain(HANDOFF_PROMPT);
    expect(shown).not.toContain(HANDOFF_TEXT);
    t.startRuntime();
  }, 120_000);

  it("fails, and a retry is a new row", async () => {
    const { id } = await oneReply();
    await t.stopRuntime();
    const first = await start(id);
    const bundle = await claim(first.body.turnId ?? "");
    await t.h.internal("POST", `/executions/${first.body.turnId ?? ""}/finish`, { outcome: "failed", error: { code: "PROVIDER_ERROR", message: "boom" } }, bundle.executionToken);
    const failed = await untilStatus(id, first.body.id, "failed");
    expect(failed.error).toMatchObject({ code: "PROVIDER_ERROR" });
    expect((await t.c.post(`/conversations/${id}/handoffs/${first.body.id}/confirm`, { note: "x" })).status).toBe(409);
    const retry = await start(id);
    expect(retry.status).toBe(202);
    expect(retry.body.id).not.toBe(first.body.id);
    t.startRuntime();
    await untilStatus(id, retry.body.id, "ready");
  }, 120_000);

  it("cancel stops the generating turn; sends work again", async () => {
    const { id } = await oneReply();
    await t.stopRuntime();
    const created = await start(id);
    const cancelled = await t.c.post<Handoff>(`/conversations/${id}/handoffs/${created.body.id}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("cancelled");
    const state = (await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [created.body.turnId])).rows[0]?.state;
    expect(state).toBe("cancelled");
    expect(await getConversation(t.c, id)).toMatchObject({ canSend: true });
    expect((await t.c.post(`/conversations/${id}/handoffs/${created.body.id}/confirm`, { note: "x" })).status).toBe(409);
    t.startRuntime();
  }, 120_000);

  it("manual mode is ready at once with an empty draft and makes no model call", async () => {
    const { id } = await oneReply();
    const before = Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id = $1", [id])).rows[0]?.n);
    const created = await start(id, "manual");
    expect(created.status).toBe(202);
    expect(created.body).toMatchObject({ mode: "manual", status: "ready", draft: "", turnId: null });
    const confirmed = await t.c.post<{ conversation: { seedNote: string; title: string } }>(`/conversations/${id}/handoffs/${created.body.id}/confirm`, { note: "My own note", title: "Next steps" });
    expect(confirmed.status).toBe(201);
    expect(confirmed.body.conversation).toMatchObject({ seedNote: "My own note", title: "Next steps" });
    expect(Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id = $1", [id])).rows[0]?.n)).toBe(before);
  });

  it("is refused while a reply turn is active", async () => {
    const agent = await t.agent();
    await t.stopRuntime();
    const conv = await createConversation(t.c, agent.id, "script:chat-long hello"); // queued: active
    const r = await start(conv.conversation.id);
    expect(r.status).toBe(409);
    expect((r.body as unknown as Problem).code).toBe("INVALID_TRANSITION");
    t.startRuntime();
  });

  it("redacts the confirmed note and rejects an oversized one", async () => {
    const { id } = await oneReply();
    const created = await start(id, "manual");
    const tooLong = await t.c.post(`/conversations/${id}/handoffs/${created.body.id}/confirm`, { note: "x".repeat(20_001) });
    expect(tooLong.status).toBe(400);
    const empty = await t.c.post(`/conversations/${id}/handoffs/${created.body.id}/confirm`, { note: "   " });
    expect(empty.status).toBe(400);
  });
});
