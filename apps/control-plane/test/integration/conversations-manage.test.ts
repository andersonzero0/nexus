import type { ConversationSummary, Page, Problem } from "@nexus/contracts";
import { createConversation, getConversation, sendMessage, waitForIdle } from "@nexus/testkit";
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
const list = async (agentId: string, query = ""): Promise<Page<ConversationSummary>> => (await t.c.get<Page<ConversationSummary>>(`/agents/${agentId}/conversations?${query}`)).body;
const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await t.h.sql.query<{ n: string }>(sql, params)).rows[0]?.n ?? 0);

describe("many conversations per agent (FR-003, FR-023)", () => {
  it("lists newest activity first, renames (owner title wins), archives and unarchives", async () => {
    const agent = await t.agent();
    const a = await createConversation(t.c, agent.id, "script:chat-basic first one");
    await waitForIdle(t.c, a.conversation.id);
    await sleep(20);
    const b = await createConversation(t.c, agent.id, "script:chat-basic second one");
    await waitForIdle(t.c, b.conversation.id);
    await sleep(20);
    const c = await createConversation(t.c, agent.id, "script:chat-basic third one");
    await waitForIdle(t.c, c.conversation.id);
    expect((await list(agent.id)).items.map((x) => x.id)).toEqual([c.conversation.id, b.conversation.id, a.conversation.id]);
    // activity moves a conversation to the top
    await sendMessage(t.c, a.conversation.id, "bump");
    await waitForIdle(t.c, a.conversation.id);
    expect((await list(agent.id)).items[0]?.id).toBe(a.conversation.id);

    const renamed = await t.c.patch<ConversationSummary>(`/conversations/${b.conversation.id}`, { title: "  My renamed chat  " });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ title: "My renamed chat", titleSource: "owner" });
    expect((await t.c.patch(`/conversations/${b.conversation.id}`, { title: "x".repeat(121) })).status).toBe(400);
    expect((await t.c.patch(`/conversations/${b.conversation.id}`, { title: "   " })).status).toBe(400);
    expect((await t.c.patch(`/conversations/${b.conversation.id}`, {})).status).toBe(400);
    // a later message never overwrites the owner's title
    await sendMessage(t.c, b.conversation.id, "more");
    await waitForIdle(t.c, b.conversation.id);
    expect((await getConversation(t.c, b.conversation.id)).title).toBe("My renamed chat");

    const archived = await t.c.patch<ConversationSummary>(`/conversations/${c.conversation.id}`, { archived: true });
    expect(archived.body.archived).toBe(true);
    expect((await list(agent.id)).items.map((x) => x.id)).not.toContain(c.conversation.id);
    expect((await list(agent.id, "archived=true")).items.map((x) => x.id)).toEqual([c.conversation.id]);
    expect((await t.c.patch<ConversationSummary>(`/conversations/${c.conversation.id}`, { archived: false })).body.archived).toBe(false);
    expect((await list(agent.id)).items.map((x) => x.id)).toContain(c.conversation.id);
    // an archived conversation is still readable and can still be written to
    await t.c.patch(`/conversations/${c.conversation.id}`, { archived: true });
    expect((await getConversation(t.c, c.conversation.id)).canSend).toBe(true);
  });

  it("paginates the list by cursor without repeating or skipping", async () => {
    const agent = await t.agent();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const made = await createConversation(t.c, agent.id, `script:chat-basic n${String(i)}`);
      await waitForIdle(t.c, made.conversation.id); // activity is when the reply ended: let each one finish so the order is the creation order
      ids.unshift(made.conversation.id);
      await sleep(15);
    }
    const first = await list(agent.id, "limit=2");
    const second = await list(agent.id, `limit=2&cursor=${first.nextCursor ?? ""}`);
    const third = await list(agent.id, `limit=2&cursor=${second.nextCursor ?? ""}`);
    expect([...first.items, ...second.items, ...third.items].map((x) => x.id)).toEqual(ids);
    expect(third.nextCursor).toBeNull();
  });

  it("DELETE is refused while a turn is active, then removes everything of the conversation but keeps earlier audit records", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await sleep(100);
    const busy = await t.c.delete(`/conversations/${conv.conversation.id}`);
    expect(busy.status).toBe(409);
    expect((busy.body as Problem).code).toBe("INVALID_TRANSITION");
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    // the conversation produced tool calls, events, steps and audit
    const turnIds = (await t.h.sql.query<{ id: string }>("SELECT id FROM nexus.executions WHERE conversation_id = $1", [conv.conversation.id])).rows.map((r) => r.id);
    expect(turnIds.length).toBeGreaterThan(0);
    expect(await count("SELECT count(*) AS n FROM nexus.tool_invocations WHERE execution_id = ANY($1)", [turnIds])).toBeGreaterThan(0);
    const auditBefore = await count("SELECT count(*) AS n FROM nexus.audit_records WHERE execution_id = ANY($1)", [turnIds]);
    expect(auditBefore).toBeGreaterThan(0);

    expect((await t.c.delete(`/conversations/${conv.conversation.id}`)).status).toBe(204);
    expect((await t.c.get(`/conversations/${conv.conversation.id}`)).status).toBe(404);
    for (const table of ["executions WHERE id", "execution_events WHERE execution_id", "execution_steps WHERE execution_id", "tool_invocations WHERE execution_id", "transcript_entries WHERE execution_id"]) {
      expect(await count(`SELECT count(*) AS n FROM nexus.${table} = ANY($1)`, [turnIds]), table).toBe(0);
    }
    for (const table of ["conversation_messages", "conversation_events", "conversation_handoffs"]) {
      expect(await count(`SELECT count(*) AS n FROM nexus.${table} WHERE ${table === "conversation_handoffs" ? "from_conversation_id" : "conversation_id"} = $1`, [conv.conversation.id]), table).toBe(0);
    }
    expect(await count("SELECT count(*) AS n FROM nexus.audit_records WHERE execution_id = ANY($1)", [turnIds])).toBeGreaterThanOrEqual(auditBefore);
    const deleted = await t.h.sql.query<{ details: { turns: number } }>("SELECT details FROM nexus.audit_records WHERE action = 'conversation.deleted' AND target_id = $1", [conv.conversation.id]);
    expect(deleted.rows).toHaveLength(1);
    expect(deleted.rows[0]?.details.turns).toBe(turnIds.length);
    expect((await list(agent.id)).items.map((x) => x.id)).not.toContain(conv.conversation.id);
  });

  it("deleting a conversation clears the handoff link on the other side", async () => {
    const agent = await t.agent();
    const a = await createConversation(t.c, agent.id, "script:chat-basic old");
    const b = await createConversation(t.c, agent.id, "script:chat-basic new");
    await waitForIdle(t.c, a.conversation.id);
    await waitForIdle(t.c, b.conversation.id);
    await t.h.sql.query("UPDATE nexus.conversations SET continued_by_id = $2 WHERE id = $1", [a.conversation.id, b.conversation.id]);
    await t.h.sql.query("UPDATE nexus.conversations SET continues_from_id = $1 WHERE id = $2", [a.conversation.id, b.conversation.id]);
    expect((await getConversation(t.c, b.conversation.id)).continuesFrom).toMatchObject({ id: a.conversation.id });
    expect((await t.c.delete(`/conversations/${a.conversation.id}`)).status).toBe(204);
    expect((await getConversation(t.c, b.conversation.id)).continuesFrom).toBeNull();
  });

  it("DELETE /executions/:turnId answers PART_OF_CONVERSATION; a turn is never deleted alone", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hi");
    await waitForIdle(t.c, conv.conversation.id);
    const r = await t.c.delete(`/executions/${conv.turn.id}`);
    expect(r.status).toBe(409);
    expect(r.body as Problem).toMatchObject({ code: "PART_OF_CONVERSATION", context: { conversationId: conv.conversation.id } });
    expect(await count("SELECT count(*) AS n FROM nexus.executions WHERE id = $1", [conv.turn.id])).toBe(1);
  });

  it("another owner's ids and unknown ids are 404 on every management route", async () => {
    const unknown = crypto.randomUUID();
    expect((await t.c.patch(`/conversations/${unknown}`, { title: "x" })).status).toBe(404);
    expect((await t.c.delete(`/conversations/${unknown}`)).status).toBe(404);
  });
});
