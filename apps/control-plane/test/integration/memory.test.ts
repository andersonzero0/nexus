import type { ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
let provider: Awaited<ReturnType<typeof scriptedProvider>>;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  provider = await scriptedProvider(c, "memory");
});
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

interface MemoryItem { id: string; content: string; sourceExecutionId: string | null; createdAt: string }

async function run(agentId: string, tool: string, input: unknown): Promise<{ bundle: ClaimBundle; res: { status: number; body: ToolCallResponse }; executionId: string }> {
  const executionId = await submit(c, agentId);
  const { bundle, stepId } = await claimAndStartStep(h, executionId);
  const res = await h.internal<ToolCallResponse>("POST", `/executions/${executionId}/tool-calls`, { idempotencyKey: `${executionId}:1`, stepId, toolCallId: "1", toolKey: tool, input }, bundle.executionToken);
  return { bundle, res, executionId };
}

describe("agent memory (US1 M2 increment)", () => {
  it("memory saved in one execution is found by memory.search in the next (the notes reach the prompt as a layer, not as memoryItems)", async () => {
    const agent = await createAgent(c, provider, { memoryMode: "persistent", toolKeys: ["memory.save", "memory.search"] });
    const first = await run(agent.id, "memory.save", { content: "The user prefers metric units.", type: "fact" });
    expect(first.bundle.tools.map((t) => t.key).sort()).toEqual(["memory.save", "memory.search"]);
    expect(first.bundle.agent.memoryItems).toEqual([]);
    expect(first.res.body).toMatchObject({ status: "succeeded", result: { content: [{ type: "text", text: "Saved as m1 (fact)." }] } });

    const second = await run(agent.id, "memory.search", { query: "metric" });
    expect(second.bundle.agent.memoryItems).toEqual([]); // spec 004: memory is a prompt layer; the field is deprecated and always empty
    // spec 004: search lines are `[m<ref> <type>] <text>`
    expect(second.res.body).toMatchObject({ status: "succeeded", result: { content: [{ type: "text", text: expect.stringMatching(/^\[m1 fact\] The user prefers metric units\.$/) as string }] } });

    const list = await c.get<MemoryItem[]>(`/agents/${agent.id}/memory`);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ content: "The user prefers metric units.", sourceExecutionId: first.executionId });
  });

  it("memory_mode=none offers no memory tools and refuses a memory call", async () => {
    const agent = await createAgent(c, provider, { memoryMode: "none", toolKeys: ["clock.now", "memory.save"] });
    const r = await run(agent.id, "memory.save", { content: "should not be stored", type: "fact" });
    expect(r.bundle.tools.map((t) => t.key)).toEqual(["clock.now"]);
    expect(r.res.body).toMatchObject({ status: "denied" });
    expect((await c.get<MemoryItem[]>(`/agents/${agent.id}/memory`)).body).toEqual([]);
  });

  it("lists, deletes one item and clears all, scoped to the agent", async () => {
    const a = await createAgent(c, provider, { memoryMode: "persistent", toolKeys: ["memory.save"] });
    const b = await createAgent(c, provider, { memoryMode: "persistent", toolKeys: ["memory.save"] });
    await run(a.id, "memory.save", { content: "a1", type: "fact" });
    await run(a.id, "memory.save", { content: "a2", type: "fact" });
    await run(b.id, "memory.save", { content: "b1", type: "fact" });
    const items = (await c.get<MemoryItem[]>(`/agents/${a.id}/memory`)).body;
    expect(items.map((i) => i.content).sort()).toEqual(["a1", "a2"]);

    expect((await c.delete(`/agents/${a.id}/memory/${items[0]?.id ?? ""}`)).status).toBe(204);
    expect((await c.get<MemoryItem[]>(`/agents/${a.id}/memory`)).body).toHaveLength(1);
    expect((await c.delete(`/agents/${a.id}/memory`)).status).toBe(204);
    expect((await c.get<MemoryItem[]>(`/agents/${a.id}/memory`)).body).toEqual([]);
    expect((await c.get<MemoryItem[]>(`/agents/${b.id}/memory`)).body).toHaveLength(1);
    expect((await c.get(`/agents/00000000-0000-4000-8000-000000000000/memory`)).status).toBe(404);
  });

  it("rejects over-long content before it is stored (≤ 4,000 chars)", async () => {
    const agent = await createAgent(c, provider, { memoryMode: "persistent", toolKeys: ["memory.save"] });
    const r = await run(agent.id, "memory.save", { content: "x".repeat(4001), type: "fact" });
    expect(r.res.body).not.toMatchObject({ status: "succeeded" });
    expect((await c.get<MemoryItem[]>(`/agents/${agent.id}/memory`)).body).toEqual([]);
  });
});
