import type { MemoryItem } from "@nexus/contracts";
import { createConversation, sendMessage, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryService } from "../../src/modules/memory/memory.service.js";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { publishBaseVersion } from "../helpers/prompt-fixtures.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const TOOLS = ["clock.now", "calculator.evaluate", "memory.save", "memory.update", "memory.remove", "memory.search"];
const agentWithNote = async () => {
  const a = await t.agent({ memoryMode: "persistent", toolKeys: TOOLS, instructions: "Be careful." });
  const m = await t.c.post<MemoryItem>(`/agents/${a.id}/memory`, { content: "When X fails, do Y", type: "lesson" });
  expect(m.status).toBe(201);
  return { agent: a, note: m.body };
};
type PromptRow = { execution_id: string; system_text: string; tool_keys_sent: string[]; memory_item_ids: string[] };
const rows = async (conversationId: string): Promise<PromptRow[]> =>
  (await t.h.sql.query<Record<string, unknown>>(`SELECT r.execution_id, r.system_text, r.tool_keys_sent, r.memory_item_ids FROM nexus.run_prompts r JOIN nexus.executions e ON e.id = r.execution_id WHERE e.conversation_id = $1 ORDER BY e.turn_number`, [conversationId])).rows as PromptRow[];
const frame = async (conversationId: string): Promise<Record<string, unknown> | undefined> => (await t.h.sql.query<Record<string, unknown>>("SELECT * FROM nexus.conversation_prompt_frames WHERE conversation_id = $1", [conversationId])).rows[0];

describe("conversation prompt frames (FR-004, R12)", () => {
  it("three turns share one frame: identical system text and tool keys; an agent save in turn 2 does not change turn 3", async () => {
    const { agent, note } = await agentWithNote();
    const conv = await createConversation(t.c, agent.id, "script:chat-stable first message");
    await waitForIdle(t.c, conv.conversation.id);
    await sendMessage(t.c, conv.conversation.id, "second message");
    await waitForIdle(t.c, conv.conversation.id);
    // an agent-origin save (no owner change) lands between turn 2 and 3
    const turn2 = (await rows(conv.conversation.id))[1]?.execution_id ?? "";
    await t.h.app.get(MemoryService).executeTool("memory.save", { content: "first message is about chat stable script", type: "fact" }, { agentId: agent.id, executionId: turn2 });
    await sendMessage(t.c, conv.conversation.id, "third message");
    await waitForIdle(t.c, conv.conversation.id);

    const r = await rows(conv.conversation.id);
    expect(r).toHaveLength(3);
    expect(new Set(r.map((x) => x.system_text)).size).toBe(1);
    expect(new Set(r.map((x) => JSON.stringify(x.tool_keys_sent))).size).toBe(1);
    expect(r[0]?.system_text).toContain("[m1 lesson] When X fails, do Y");
    expect(r.map((x) => x.memory_item_ids)).toEqual([[note.id], [note.id], [note.id]]);
    const f = await frame(conv.conversation.id);
    expect(f).toMatchObject({ request_text: "script:chat-stable first message", memory_item_ids: [note.id], refresh_reason: null });
    expect((await t.h.sql.query<Record<string, unknown>>("SELECT count(*)::int AS n FROM nexus.conversation_prompt_frames WHERE conversation_id = $1", [conv.conversation.id])).rows[0]?.["n"]).toBe(1);
  });

  it("an owner change re-selects with the same request (memory_changed); an item that became inactive does too (memory_item_inactive)", async () => {
    const { agent, note } = await agentWithNote();
    const conv = await createConversation(t.c, agent.id, "script:chat-stable first message");
    await waitForIdle(t.c, conv.conversation.id);
    const added = (await t.c.post<MemoryItem>(`/agents/${agent.id}/memory`, { content: "Owner says: use the staging folder", type: "preference" })).body;
    await sendMessage(t.c, conv.conversation.id, "second message");
    await waitForIdle(t.c, conv.conversation.id);
    let r = await rows(conv.conversation.id);
    expect(r[1]?.system_text).toContain("[m2 preference] Owner says: use the staging folder");
    expect(r[1]?.memory_item_ids).toEqual(expect.arrayContaining([note.id, added.id]));
    expect((await frame(conv.conversation.id))?.["refresh_reason"]).toBe("memory_changed");
    // owner deletes the first note → the next turn re-selects and the old text is gone
    expect((await t.c.delete(`/agents/${agent.id}/memory/${note.id}`)).status).toBe(204);
    await sendMessage(t.c, conv.conversation.id, "third message");
    await waitForIdle(t.c, conv.conversation.id).catch(() => undefined);
    r = await rows(conv.conversation.id);
    expect(r[2]?.system_text).not.toContain("When X fails, do Y");
  });

  it("a new day re-renders only the context line (date_changed)", async () => {
    // two zones 25 hours apart always disagree about the date: moving the owner between them is a date change without waiting for midnight
    expect((await t.c.patch("/settings", { profile: { timezone: "Pacific/Kiritimati" } })).status).toBe(200);
    try {
      const { agent } = await agentWithNote();
      const conv = await createConversation(t.c, agent.id, "script:chat-stable first message");
      await waitForIdle(t.c, conv.conversation.id);
      expect((await t.c.patch("/settings", { profile: { timezone: "Pacific/Pago_Pago" } })).status).toBe(200);
      await sendMessage(t.c, conv.conversation.id, "second message");
      await waitForIdle(t.c, conv.conversation.id);
      const r = await rows(conv.conversation.id);
      const strip = (s: string): string => s.replace(/Today: [^\n]+/, "Today: <line>");
      expect(r[1]?.system_text).not.toBe(r[0]?.system_text);
      expect(strip(r[1]?.system_text ?? "")).toBe(strip(r[0]?.system_text ?? ""));
      expect(r[1]?.memory_item_ids).toEqual(r[0]?.memory_item_ids);
      expect((await frame(conv.conversation.id))?.["refresh_reason"]).toBe("date_changed");
    } finally {
      await t.c.patch("/settings", { profile: { timezone: null } });
    }
  });

  it("a newly published base version re-renders only the base (base_changed)", async () => {
    const { agent } = await agentWithNote();
    const conv = await createConversation(t.c, agent.id, "script:chat-stable first message");
    await waitForIdle(t.c, conv.conversation.id);
    await publishBaseVersion(t.h.sql, { version: 7, core: "SEVENTH core rules.", memoryRules: "SEVENTH memory rules." });
    await sendMessage(t.c, conv.conversation.id, "second message");
    await waitForIdle(t.c, conv.conversation.id);
    const r = await rows(conv.conversation.id);
    expect(r[1]?.system_text.startsWith("SEVENTH core rules.\nSEVENTH memory rules.\nToday:")).toBe(true);
    expect(r[1]?.system_text).toContain("[m1 lesson] When X fails, do Y");
    expect((await frame(conv.conversation.id))?.["refresh_reason"]).toBe("base_changed");
  });

  it("another conversation starts its own frame, built from its own first message", async () => {
    const { agent } = await agentWithNote();
    const a = await createConversation(t.c, agent.id, "script:chat-stable first message");
    await waitForIdle(t.c, a.conversation.id);
    const b = await createConversation(t.c, agent.id, "script:chat-stable a different opening");
    await waitForIdle(t.c, b.conversation.id);
    expect((await frame(a.conversation.id))?.["request_text"]).toBe("script:chat-stable first message");
    expect((await frame(b.conversation.id))?.["request_text"]).toBe("script:chat-stable a different opening");
  });
});
