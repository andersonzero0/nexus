import type { HistoryItem, HistoryPage } from "@nexus/contracts";
import { createConversation, sendMessage, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const history = async (query = ""): Promise<HistoryPage> => (await t.c.get<HistoryPage>(`/history?${query}`)).body;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const waitTask = async (id: string): Promise<void> => {
  for (let i = 0; i < 200; i++) {
    const s = (await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [id])).rows[0]?.state ?? "";
    if (["completed", "failed", "cancelled", "interrupted"].includes(s)) return;
    await sleep(50);
  }
};

describe("GET /history: tasks and tool-using conversations (US4, SC-007)", () => {
  it("20 plain messages and 2 tool-using ones add exactly ONE conversation item with 2 replies, and no other item", async () => {
    const agent = await t.agent();
    const before = await history("limit=200");
    const conv = await createConversation(t.c, agent.id, "script:chat-mixed message 1");
    await waitForIdle(t.c, conv.conversation.id);
    for (let i = 2; i <= 22; i++) {
      await sendMessage(t.c, conv.conversation.id, `message ${String(i)}`);
      await waitForIdle(t.c, conv.conversation.id, 30_000);
    }
    const after = await history("limit=200");
    const added = after.items.filter((i) => !before.items.some((b) => JSON.stringify(b) === JSON.stringify(i)));
    expect(added).toHaveLength(1);
    const item = added[0] as Extract<HistoryItem, { kind: "conversation" }>;
    expect(item.kind).toBe("conversation");
    expect(item.conversation).toMatchObject({ id: conv.conversation.id, toolTurns: 2 });
    expect(item.conversation.replies).toHaveLength(2);
    expect(item.conversation.replies.map((r) => r.number)).toEqual([...item.conversation.replies.map((r) => r.number)].sort((a, b) => b - a)); // newest first
    expect(item.sortAt).toBe(item.conversation.lastToolTurnAt);
    // 22 turns ran; the 20 plain ones are nowhere in the history
    expect(Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id = $1", [conv.conversation.id])).rows[0]?.n)).toBe(22);
  }, 180_000);

  it("a conversation with only plain replies never appears; a denied call counts as tool use", async () => {
    const agent = await t.agent();
    const plain = await createConversation(t.c, agent.id, "script:chat-basic only chat");
    await waitForIdle(t.c, plain.conversation.id);
    const denied = await createConversation(t.c, agent.id, "script:chat-denied try");
    await waitForIdle(t.c, denied.conversation.id);
    const ids = (await history("limit=200")).items.flatMap((i) => (i.kind === "conversation" ? [i.conversation.id] : []));
    expect(ids).not.toContain(plain.conversation.id);
    expect(ids).toContain(denied.conversation.id);
  });

  it("merges tasks (unchanged summary) and conversations newest first, with cursor pagination that never splits an item", async () => {
    const agent = await t.agent();
    const task1 = await submit(t.c, agent.id, "task one");
    await waitTask(task1);
    await sleep(15);
    const c1 = await createConversation(t.c, agent.id, "script:chat-tool one");
    await waitForIdle(t.c, c1.conversation.id);
    await sleep(15);
    const task2 = await submit(t.c, agent.id, "task two");
    await waitTask(task2);
    await sleep(15);
    const c2 = await createConversation(t.c, agent.id, "script:chat-tool two");
    await waitForIdle(t.c, c2.conversation.id);
    const key = (i: HistoryItem): string => (i.kind === "execution" ? i.execution.id : i.conversation.id);
    const ours = [c2.conversation.id, task2, c1.conversation.id, task1];
    const all = await history(`agentId=${agent.id}&limit=200`);
    expect(all.items.map(key)).toEqual(ours);
    const task = all.items.find((i) => i.kind === "execution");
    expect(task ? Object.keys(task.execution).sort() : []).toEqual(["activity", "agent", "createdAt", "durationMs", "endedAt", "estCostUsd", "id", "startedAt", "state", "task"]);
    // pages of 1: every item exactly once, in order
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const page: HistoryPage = await history(`agentId=${agent.id}&limit=1${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.items.map(key));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(ours);
  });

  it("filters by agent and by date, and a state filter applies to tasks only", async () => {
    const a = await t.agent();
    const b = await t.agent();
    const conv = await createConversation(t.c, a.id, "script:chat-tool filter");
    await waitForIdle(t.c, conv.conversation.id);
    const task = await submit(t.c, b.id, "script:clock-and-calculator go");
    await waitTask(task);
    expect((await history(`agentId=${a.id}&limit=50`)).items.map((i) => (i.kind === "execution" ? i.execution.id : i.conversation.id))).toEqual([conv.conversation.id]);
    expect((await history(`agentId=${b.id}&limit=50`)).items.map((i) => (i.kind === "execution" ? i.execution.id : i.conversation.id))).toEqual([task]);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect((await history(`agentId=${a.id}&from=${encodeURIComponent(future)}`)).items).toEqual([]);
    const past = new Date(Date.now() - 3_600_000).toISOString();
    expect((await history(`agentId=${a.id}&from=${encodeURIComponent(past)}`)).items).toHaveLength(1);
    expect((await history(`agentId=${a.id}&to=${encodeURIComponent(past)}`)).items).toEqual([]);
    expect((await history(`agentId=${a.id}&state=completed`)).items).toEqual([]); // a conversation has no state
    expect((await history(`agentId=${b.id}&state=completed`)).items).toHaveLength(1);
    expect((await t.c.get(`/history?limit=0`)).status).toBe(400);
    expect((await t.c.get(`/history?cursor=garbage`)).status).toBe(400);
  });
});
