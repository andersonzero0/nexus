import type { MemoryItem } from "@nexus/contracts";
import { createConversation, sendMessage, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryService } from "../../src/modules/memory/memory.service.js";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const TOOLS = ["clock.now", "calculator.evaluate", "memory.save", "memory.update", "memory.remove", "memory.search"];
const sys = async (conversationId: string): Promise<string[]> => (await t.h.sql.query<Record<string, unknown>>(`SELECT r.system_text FROM nexus.run_prompts r JOIN nexus.executions e ON e.id = r.execution_id WHERE e.conversation_id = $1 ORDER BY e.turn_number`, [conversationId])).rows.map((r) => r["system_text"] as string);
const reason = async (conversationId: string): Promise<unknown> => (await t.h.sql.query<Record<string, unknown>>("SELECT refresh_reason FROM nexus.conversation_prompt_frames WHERE conversation_id = $1", [conversationId])).rows[0]?.["refresh_reason"];

describe("frame refresh on owner change or an inactive injected item (US5-AS3/6/7, R11/R12)", () => {
  it("an owner edit between turns re-selects with the same request; an owner reject of a pending item changes nothing injected", async () => {
    const a = await t.agent({ memoryMode: "persistent", toolKeys: TOOLS });
    const note = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory`, { content: "When X fails, do Y", type: "lesson" })).body;
    const conv = await createConversation(t.c, a.id, "script:chat-stable first message");
    await waitForIdle(t.c, conv.conversation.id);
    expect((await t.c.patch(`/agents/${a.id}/memory/${note.id}`, { content: "When X fails, do Y" + " and then tell the owner" })).status).toBe(200);
    await sendMessage(t.c, conv.conversation.id, "second");
    await waitForIdle(t.c, conv.conversation.id).catch(() => undefined);
    const texts = await sys(conv.conversation.id);
    expect(texts[0]).toContain("[m1 lesson] When X fails, do Y\n");
    expect(texts[1]).toContain("[m1 lesson] When X fails, do Y and then tell the owner");
    expect(await reason(conv.conversation.id)).toBe("memory_changed");
  });

  it("an injected note that becomes pending (agent change under review) leaves the next turn, old text included (memory_item_inactive)", async () => {
    const a = await t.agent({ memoryMode: "persistent", toolKeys: TOOLS });
    const note = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory`, { content: "When X fails, do Y", type: "lesson" })).body;
    await t.c.patch(`/agents/${a.id}/prompt-settings`, { memory: { lessonReview: true } });
    const conv = await createConversation(t.c, a.id, "script:chat-stable first message");
    await waitForIdle(t.c, conv.conversation.id);
    const turn1 = (await t.h.sql.query<Record<string, unknown>>("SELECT id FROM nexus.executions WHERE conversation_id = $1", [conv.conversation.id])).rows[0]?.["id"] as string;
    // the agent rewrites the approved lesson: with review on it goes back to pending
    await t.h.app.get(MemoryService).executeTool("memory.update", { ref: "m1", content: "When X fails, do Q" }, { agentId: a.id, executionId: turn1 });
    expect((await t.c.get<MemoryItem[]>(`/agents/${a.id}/memory`)).body[0]).toMatchObject({ id: note.id, status: "pending" });
    await sendMessage(t.c, conv.conversation.id, "second");
    await waitForIdle(t.c, conv.conversation.id).catch(() => undefined);
    const texts = await sys(conv.conversation.id);
    expect(texts[1]).not.toContain("do Y");
    expect(texts[1]).not.toContain("do Q");
    expect(await reason(conv.conversation.id)).toBe("memory_item_inactive");
  });

  it("Teach this from the conversation: an active owner-origin lesson reaches the next turn", async () => {
    const a = await t.agent({ memoryMode: "persistent", toolKeys: TOOLS });
    const conv = await createConversation(t.c, a.id, "script:chat-basic hello");
    await waitForIdle(t.c, conv.conversation.id);
    const taught = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory/teach`, { content: "no, use the staging folder", type: "lesson", conversationId: conv.conversation.id })).body;
    expect(taught.origin).toMatchObject({ kind: "owner", conversationId: conv.conversation.id });
    await sendMessage(t.c, conv.conversation.id, "again");
    await waitForIdle(t.c, conv.conversation.id).catch(() => undefined);
    expect((await sys(conv.conversation.id))[1]).toContain("[m1 lesson] no, use the staging folder");
  });
});
