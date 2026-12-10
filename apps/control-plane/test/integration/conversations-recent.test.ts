import type { ConversationSummary, Page } from "@nexus/contracts";
import { createConversation, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const start = async (agentId: string, text: string): Promise<string> => {
  const c = await createConversation(t.c, agentId, text);
  await waitForIdle(t.c, c.conversation.id);
  return c.conversation.id;
};

describe("GET /conversations (recent across agents)", () => {
  it("lists conversations of every agent, newest activity first", async () => {
    const a = await t.agent();
    const b = await t.agent();
    const first = await start(a.id, "script:chat-basic first");
    const second = await start(b.id, "script:chat-basic second");
    const res = await t.c.get<Page<ConversationSummary>>("/conversations?limit=200");
    expect(res.status).toBe(200);
    const ids = res.body.items.map((i) => i.id);
    expect(ids.indexOf(second)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(second)).toBeLessThan(ids.indexOf(first));
    expect(new Set(res.body.items.map((i) => i.agent.id)).has(a.id)).toBe(true);
    expect(new Set(res.body.items.map((i) => i.agent.id)).has(b.id)).toBe(true);
  });

  it("archived=true returns only archived ones", async () => {
    const a = await t.agent();
    const keep = await start(a.id, "script:chat-basic keep");
    const gone = await start(a.id, "script:chat-basic gone");
    await t.c.patch(`/conversations/${gone}`, { archived: true });
    const live = (await t.c.get<Page<ConversationSummary>>("/conversations?limit=200")).body.items.map((i) => i.id);
    const archived = (await t.c.get<Page<ConversationSummary>>("/conversations?archived=true&limit=200")).body.items.map((i) => i.id);
    expect(live).toContain(keep);
    expect(live).not.toContain(gone);
    expect(archived).toContain(gone);
    expect(archived).not.toContain(keep);
  });

  it("pages with a cursor without repeating or skipping", async () => {
    const a = await t.agent();
    for (const n of ["p1", "p2", "p3"]) await start(a.id, `script:chat-basic ${n}`);
    const all = (await t.c.get<Page<ConversationSummary>>("/conversations?limit=200")).body.items.map((i) => i.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const q: string = `/conversations?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page: Page<ConversationSummary> = (await t.c.get<Page<ConversationSummary>>(q)).body;
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all);
  });

  it("includes conversations of a deleted agent with agent.deleted true", async () => {
    const a = await t.agent();
    const id = await start(a.id, "script:chat-basic orphan");
    expect((await t.c.delete(`/agents/${a.id}`)).status).toBeLessThan(300);
    const item = (await t.c.get<Page<ConversationSummary>>("/conversations?limit=200")).body.items.find((i) => i.id === id);
    expect(item?.agent.deleted).toBe(true);
  });

  it("rejects a malformed cursor and an out-of-range limit", async () => {
    expect((await t.c.get("/conversations?cursor=not-a-cursor")).status).toBe(400);
    expect((await t.c.get("/conversations?limit=0")).status).toBe(400);
    expect((await t.c.get("/conversations?limit=201")).status).toBe(400);
  });
});
