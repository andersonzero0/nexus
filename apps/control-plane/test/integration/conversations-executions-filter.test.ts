import type { Dashboard, ExecutionDetail, ExecutionSummary, Page } from "@nexus/contracts";
import { TestWsClient, createConversation, waitForIdle } from "@nexus/testkit";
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

describe("turns are not tasks (FR-022, FR-034, R11)", () => {
  it("GET /executions never lists turns by default, kind=all does; the detail names its conversation", async () => {
    const agent = await t.agent();
    const task = await submit(t.c, agent.id, "a task");
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hello");
    await waitForIdle(t.c, conv.conversation.id);
    await t.h.sql.query("SELECT 1");
    const tasks = await t.c.get<Page<ExecutionSummary>>("/executions?limit=200");
    expect(tasks.body.items.map((e) => e.id)).toContain(task);
    expect(tasks.body.items.map((e) => e.id)).not.toContain(conv.turn.id);
    expect((await t.c.get<Page<ExecutionSummary>>("/executions?limit=200&kind=task")).body.items.map((e) => e.id)).not.toContain(conv.turn.id);
    expect((await t.c.get<Page<ExecutionSummary>>("/executions?limit=200&kind=all")).body.items.map((e) => e.id)).toEqual(expect.arrayContaining([task, conv.turn.id]));
    const detail = await t.c.get<ExecutionDetail>(`/executions/${conv.turn.id}`);
    expect(detail.body.conversation).toEqual({ id: conv.conversation.id, title: conv.conversation.title, turnNumber: 1, kind: "reply" });
    expect((await t.c.get<ExecutionDetail>(`/executions/${task}`)).body.conversation).toBeUndefined();
    expect((await t.c.delete(`/executions/${conv.turn.id}`)).status).toBe(409);
  });

  it("the executions topic snapshot and deltas cover tasks only", async () => {
    const agent = await t.agent();
    const origin = t.h.origin;
    const ws = new TestWsClient(`${origin.replace("http", "ws")}/api/ws`, { origin, cookie: t.c.sessionCookie ?? "" });
    await ws.opened;
    ws.send({ op: "subscribe", id: "s1", topic: "executions" });
    await ws.waitFor((f) => f["op"] === "subscribed");
    const conv = await createConversation(t.c, agent.id, "script:chat-basic topic");
    await waitForIdle(t.c, conv.conversation.id);
    const task = await submit(t.c, agent.id, "a task for the topic");
    await ws.waitFor((f) => f["op"] === "event" && (f["event"] as { summary?: { id: string } }).summary?.id === task);
    const seen = ws.frames.flatMap((f) => (f["op"] === "event" ? [((f["event"] as { summary?: { id: string } }).summary ?? {}).id] : []));
    expect(seen).not.toContain(conv.turn.id);
    const snapshot = ws.frames.find((f) => f["op"] === "subscribed") as { snapshot?: { items: Array<{ id: string }> } } | undefined;
    expect((snapshot?.snapshot?.items ?? []).map((i) => i.id)).not.toContain(conv.turn.id);
    ws.close();
  });

  it("the dashboard counts tasks only, keeps its shape, and shows only tool/approval events of replies", async () => {
    const agent = await t.agent();
    // let the tasks of the earlier tests finish so the baseline cannot move under the comparison
    for (let i = 0; i < 100 && (await t.c.get<Dashboard>("/dashboard")).body.metrics.activeExecutions > 0; i++) await new Promise((r) => setTimeout(r, 100));
    const before = (await t.c.get<Dashboard>("/dashboard")).body;
    const convPlain = await createConversation(t.c, agent.id, "script:chat-basic plain");
    await waitForIdle(t.c, convPlain.conversation.id);
    const convTool = await createConversation(t.c, agent.id, "script:chat-tool tool");
    await waitForIdle(t.c, convTool.conversation.id);
    const after = (await t.c.get<Dashboard>("/dashboard")).body;
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    expect(after.executions.last24h).toBe(before.executions.last24h);
    expect(after.executions.active.map((e) => e.id)).not.toContain(convTool.turn.id);
    expect(after.executions.recent.map((e) => e.id)).not.toContain(convTool.turn.id);
    expect(after.metrics.activeExecutions).toBe(before.metrics.activeExecutions);
    expect(after.metrics.successRate24h).toEqual(before.metrics.successRate24h);
    // 20 plain replies add nothing to the recent events; a reply's tool.* events may appear, its state changes never
    const turnIds = new Set([convPlain.turn.id, convTool.turn.id]);
    const fromTurns = after.recentEvents.filter((e) => turnIds.has(e.executionId));
    expect(fromTurns.every((e) => e.type.startsWith("tool.") || e.type.startsWith("approval."))).toBe(true);
    expect(after.recentEvents.some((e) => e.executionId === convPlain.turn.id)).toBe(false);
  });
});
