import type { ConversationDetail, ConversationTurn, ExecutionSummary, Page, Problem } from "@nexus/contracts";
import { createConversation, getConversation, listTurns, sendMessage, sendMessageRaw, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const agentTexts = (turn: ConversationTurn): string[] => turn.events.filter((e) => e["type"] === "agent.message").map((e) => (e["payload"] as { text: string }).text);
const countRows = async (sql: string, params: unknown[] = []): Promise<number> => Number((await t.h.sql.query<{ n: string }>(sql, params)).rows[0]?.n ?? 0);

describe("US1: talk to an agent (V-C1)", () => {
  it("creates a conversation with its first message: auto title, delivered, turn 1, plain reply without tools", async () => {
    const agent = await t.agent();
    const tasksBefore = await countRows("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id IS NULL");
    const res = await t.c.post<{ conversation: ConversationDetail; message: { id: string; status: string }; turn: { id: string; number: number } }>(`/agents/${agent.id}/conversations`, { text: "script:chat-basic   hello   there", clientMessageId: crypto.randomUUID() });
    expect(res.status).toBe(201);
    expect(res.body.message.status).toBe("delivered");
    expect(res.body.turn.number).toBe(1);
    expect(res.body.conversation.titleSource).toBe("auto");
    expect(res.body.conversation.title).toBe("script:chat-basic hello there");
    expect(res.body.conversation.status).toBe("replying");

    const done = await waitForIdle(t.c, res.body.conversation.id);
    expect(done.status).toBe("idle");
    const { turns } = await listTurns(t.c, done.id);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ number: 1, kind: "reply", state: "completed", usedTools: false });
    expect(agentTexts(turns[0] as ConversationTurn)[0]).toContain("Hello! I am a scripted agent");
    // FR-006: exactly one model request, no classification step, and no execution other than the turn itself
    expect(turns[0]?.events.filter((e) => e["type"] === "tool.requested")).toHaveLength(0);
    expect(await countRows("SELECT count(*) AS n FROM nexus.execution_steps WHERE execution_id = $1", [turns[0]?.id])).toBe(1);
    expect(await countRows("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id IS NULL")).toBe(tasksBefore);
    // the chat is not the task list
    const list = await t.c.get<Page<ExecutionSummary>>("/executions?limit=200");
    expect(list.body.items.some((e) => e.id === turns[0]?.id)).toBe(false);
    const all = await t.c.get<Page<ExecutionSummary>>("/executions?limit=200&kind=all");
    expect(all.body.items.some((e) => e.id === turns[0]?.id)).toBe(true);
  });

  it("a follow-up reply receives the earlier turns (requireInTranscript passes) and answers from the new message", async () => {
    const agent = await t.agent();
    const first = await createConversation(t.c, agent.id, "script:chat-basic hello");
    await waitForIdle(t.c, first.conversation.id);
    const sent = await sendMessage(t.c, first.conversation.id, "and what about tomorrow?");
    expect(sent).toMatchObject({ message: { status: "delivered", ordinal: 2 }, turn: { number: 2 } });
    await waitForIdle(t.c, first.conversation.id);
    const { turns } = await listTurns(t.c, first.conversation.id);
    const second = turns.find((x) => x.number === 2);
    expect(second?.state).toBe("completed");
    expect(agentTexts(second as ConversationTurn).join(" ")).toContain('you said "and what about tomorrow?"');
    expect(agentTexts(second as ConversationTurn).join(" ")).toContain("Reply 2");
  });

  it("shows tool use as events of the turn, and reopening returns the same entries in the same order", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-tool what time is it?");
    await waitForIdle(t.c, conv.conversation.id);
    const a = await listTurns(t.c, conv.conversation.id);
    const turn = a.turns[0] as ConversationTurn;
    const types = turn.events.map((e) => String(e["type"]));
    expect(types.indexOf("tool.requested")).toBeGreaterThan(-1);
    expect(types.indexOf("tool.succeeded")).toBeGreaterThan(types.indexOf("tool.requested"));
    expect(turn.usedTools).toBe(true);
    expect(turn.events.find((e) => e["type"] === "tool.requested")?.["payload"]).toMatchObject({ toolKey: "clock.now" });
    const b = await listTurns(t.c, conv.conversation.id);
    expect(b.turns).toEqual(a.turns);
    expect((await getConversation(t.c, conv.conversation.id)).lastSeq).toBeGreaterThan(0);
  });

  it("refuses with the SAME code and message as a task before storing anything (FR-010)", async () => {
    const problem = (r: { status: number; body: unknown }): Pick<Problem, "code" | "detail"> & { status: number } => ({ status: r.status, code: (r.body as Problem).code, detail: (r.body as Problem).detail });
    const cases: Array<{ name: string; arrange: (agentId: string) => Promise<void> }> = [
      { name: "disabled", arrange: async (id) => { await t.c.post(`/agents/${id}/disable`, {}); } },
      { name: "model unavailable", arrange: async () => { await t.h.sql.query("UPDATE nexus.model_catalog_entries SET available = false WHERE model_id = 'scripted-1'"); } },
      { name: "credential missing", arrange: async (id) => { await t.h.sql.query("UPDATE nexus.agents SET provider_credential_id = NULL WHERE id = $1", [id]); } },
    ];
    for (const c of cases) {
      const agent = await t.agent();
      const ok = await createConversation(t.c, (await t.agent()).id, "script:chat-basic ok");
      await waitForIdle(t.c, ok.conversation.id);
      await c.arrange(agent.id);
      const task = await t.c.post(`/agents/${agent.id}/executions`, { task: "x" });
      expect(task.status, c.name).toBeGreaterThanOrEqual(400);
      const create = await t.c.post(`/agents/${agent.id}/conversations`, { text: "hello", clientMessageId: crypto.randomUUID() });
      expect(problem(create), c.name).toEqual(problem(task));
      expect(await countRows("SELECT count(*) AS n FROM nexus.conversations WHERE agent_id = $1", [agent.id]), c.name).toBe(0);
      await t.h.sql.query("UPDATE nexus.model_catalog_entries SET available = true");
    }
    // a send into an existing conversation whose agent became unusable: same code, text not stored
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hi");
    await waitForIdle(t.c, conv.conversation.id);
    await t.c.post(`/agents/${agent.id}/disable`, {});
    const task = await t.c.post(`/agents/${agent.id}/executions`, { task: "x" });
    const send = await sendMessageRaw(t.c, conv.conversation.id, "will not be stored");
    expect(problem(send)).toEqual(problem(task));
    expect((send.body as unknown as Problem).code).toBe("AGENT_DISABLED");
    expect(await countRows("SELECT count(*) AS n FROM nexus.conversation_messages WHERE conversation_id = $1", [conv.conversation.id])).toBe(1);
    const detail = await getConversation(t.c, conv.conversation.id);
    expect(detail).toMatchObject({ canSend: false, sendBlockedReason: { code: "AGENT_DISABLED" } });
  });

  it("refuses PERMISSION_MISSING like a task", async () => {
    const agent = await t.agent({ toolKeys: ["desktop.mouse"] });
    const task = await t.c.post<Problem>(`/agents/${agent.id}/executions`, { task: "x" });
    const create = await t.c.post<Problem>(`/agents/${agent.id}/conversations`, { text: "hello", clientMessageId: crypto.randomUUID() });
    expect(task.body.code).toBe("PERMISSION_MISSING");
    expect(create.status).toBe(task.status);
    expect(create.body.code).toBe("PERMISSION_MISSING");
    expect(create.body.detail).toBe(task.body.detail);
  });

  it("validates text (1–20,000 after trim) and answers 404 for unknown ids", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hi");
    await waitForIdle(t.c, conv.conversation.id);
    for (const text of ["", "   \n  ", "x".repeat(20_001)]) {
      expect((await sendMessageRaw(t.c, conv.conversation.id, text)).status).toBe(400);
      expect((await t.c.post(`/agents/${agent.id}/conversations`, { text, clientMessageId: crypto.randomUUID() })).status).toBe(400);
    }
    expect((await sendMessageRaw(t.c, conv.conversation.id, "x".repeat(20_000))).status).toBe(202);
    const unknown = crypto.randomUUID();
    expect((await sendMessageRaw(t.c, unknown, "hi")).status).toBe(404);
    expect((await t.c.get(`/conversations/${unknown}`)).status).toBe(404);
    expect((await t.c.get(`/conversations/${unknown}/turns`)).status).toBe(404);
    expect((await t.c.post(`/agents/${unknown}/conversations`, { text: "hi", clientMessageId: crypto.randomUUID() })).status).toBe(404);
  });

  it("a repeated clientMessageId returns the first outcome and creates no second turn or message", async () => {
    const agent = await t.agent();
    const id = crypto.randomUUID();
    const first = await t.c.post<{ conversation: ConversationDetail; turn: { id: string } }>(`/agents/${agent.id}/conversations`, { text: "script:chat-basic once", clientMessageId: id });
    const again = await t.c.post<{ conversation: ConversationDetail; turn: { id: string } }>(`/agents/${agent.id}/conversations`, { text: "script:chat-basic once", clientMessageId: id });
    expect(again.status).toBe(201);
    expect(again.body.conversation.id).toBe(first.body.conversation.id);
    expect(again.body.turn.id).toBe(first.body.turn.id);
    await waitForIdle(t.c, first.body.conversation.id);
    const m1 = await sendMessage(t.c, first.body.conversation.id, "second", crypto.randomUUID().replace(/^.{8}/, "aaaaaaaa"));
    const m2 = await sendMessage(t.c, first.body.conversation.id, "second", crypto.randomUUID().replace(/^.{8}/, "aaaaaaaa"));
    expect(m2.message.id).not.toBe(m1.message.id); // different ids (random tail), sanity check of the helper
    const fixed = crypto.randomUUID();
    const s1 = await sendMessage(t.c, first.body.conversation.id, "third", fixed);
    const s2 = await sendMessage(t.c, first.body.conversation.id, "third", fixed);
    expect(s2).toEqual(s1);
    await waitForIdle(t.c, first.body.conversation.id);
    expect(await countRows("SELECT count(*) AS n FROM nexus.conversation_messages WHERE conversation_id = $1 AND text = 'third'", [first.body.conversation.id])).toBe(1);
    // every accepted message reached the model exactly once (how many turns they collapse into depends on timing)
    expect(await countRows("SELECT count(*) AS n FROM nexus.conversation_messages WHERE conversation_id = $1 AND status <> 'delivered'", [first.body.conversation.id])).toBe(0);
    expect(await countRows("SELECT count(*) AS n FROM nexus.conversation_messages WHERE conversation_id = $1", [first.body.conversation.id])).toBe(4);
  });
});
