import type { ClaimBundle, ExecutionDetail, MemoryItem, RunPromptRecord, ToolCallResponse } from "@nexus/contracts";
import { createConversation, waitForIdle } from "@nexus/testkit";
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

const TOOLS = ["clock.now", "calculator.evaluate", "memory.save", "memory.update", "memory.remove", "memory.search"];
const persistent = (over: Record<string, unknown> = {}) => t.agent({ memoryMode: "persistent", toolKeys: TOOLS, instructions: "Be careful.", ...over });
const waitDone = async (id: string): Promise<ExecutionDetail> => {
  for (let i = 0; i < 300; i++) {
    const d = (await t.c.get<ExecutionDetail>(`/executions/${id}`)).body;
    if (["completed", "failed", "cancelled"].includes(d.state)) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("did not finish");
};
const run = async (agentId: string, text: string): Promise<{ id: string; detail: ExecutionDetail }> => {
  const id = await submit(t.c, agentId, text);
  return { id, detail: await waitDone(id) };
};
const items = async (agentId: string, q = ""): Promise<MemoryItem[]> => (await t.c.get<MemoryItem[]>(`/agents/${agentId}/memory${q}`)).body;
const promptOf = async (id: string): Promise<RunPromptRecord> => (await t.c.get<RunPromptRecord>(`/executions/${id}/prompt`)).body;
const invocations = async (id: string): Promise<Array<{ toolKey: string; status: string; error: { code: string } | null }>> => (await t.c.get<Array<{ toolKey: string; status: string; error: { code: string } | null }>>(`/executions/${id}/tool-invocations`)).body;

/** A hand-played run for calls that need exact inputs and results. */
async function handRun(agentId: string): Promise<{ call: (name: string, input: unknown) => Promise<ToolCallResponse>; bundle: ClaimBundle; id: string }> {
  await t.stopRuntime();
  const id = await submit(t.c, agentId, "hand");
  const claim = (await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "hand", jobKind: "start" }, t.h.runtimeToken)).body;
  const step = (await t.h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, claim.executionToken)).body;
  let n = 0;
  return {
    id, bundle: claim,
    call: async (toolKey, input) => (await t.h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${String(++n)}`, stepId: step.stepId, toolCallId: String(n), toolKey, input }, claim.executionToken)).body,
  };
}
const text = (r: ToolCallResponse): string => (r.status === "succeeded" ? r.result.content.map((b) => (b.type === "text" ? b.text : "")).join("") : "");
const errOf = (r: ToolCallResponse): string => (r.status === "failed" ? `${r.error.code}: ${r.error.message}` : r.status);

describe("learning memory through the tools (V-P4)", () => {
  it("run 1 saves a lesson as m1; run 2 sees it in its system text, applies it without searching, and the note counts as used", async () => {
    const a = await persistent();
    const first = await run(a.id, "script:lesson-save");
    expect(first.detail.state).toBe("completed");
    const [m1] = await items(a.id);
    expect(m1).toMatchObject({ ref: "m1", type: "lesson", status: "active", content: "When X fails, do Y", origin: { kind: "execution", executionId: first.id }, sourceExecutionId: first.id, lastChangedBy: "agent", useCount: 0 });
    const audit = (await t.h.sql.query<Record<string, unknown>>("SELECT details FROM nexus.audit_records WHERE action = 'memory.item_created' AND target_id = $1", [a.id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]?.["details"]).toEqual({ itemId: m1?.id, ref: "m1", type: "lesson", status: "active", actor: "agent" });
    expect(JSON.stringify(audit)).not.toContain("do Y");

    const second = await run(a.id, "script:lesson-apply X happened");
    expect(second.detail.state).toBe("completed"); // the script's requireInSystem passed
    const rec = await promptOf(second.id);
    expect(rec.system).toContain("[m1 lesson] When X fails, do Y");
    expect(rec.memory).toEqual([{ ref: "m1", type: "lesson", itemId: m1?.id }]);
    expect(rec.layers.map((l) => l.kind)).toEqual(["base", "context", "memory", "instructions"]);
    expect((await invocations(second.id)).map((i) => i.toolKey)).not.toContain("memory.search");
    expect((await items(a.id))[0]).toMatchObject({ useCount: 1 });
    expect((await items(a.id))[0]?.lastUsedAt).not.toBeNull();
    // the base mentions the memory rules only for a persistent agent
    expect(rec.system).toContain("11. Before the task, read your memory notes below");
  });

  it("memory.save needs a type; a normalized duplicate is refused with the ref; search lines carry ref and type", async () => {
    const a = await persistent();
    const r = await handRun(a.id);
    expect(errOf(await r.call("memory.save", { content: "no type here" }))).toMatch(/INVALID_INPUT/);
    expect(text(await r.call("memory.save", { content: "Use PDF for reports", type: "preference" }))).toBe("Saved as m1 (preference).");
    expect(errOf(await r.call("memory.save", { content: "  use  pdf for REPORTS\n", type: "fact" }))).toBe("MEMORY_DUPLICATE: This is already saved as m1. Use memory.update to change it.");
    expect(text(await r.call("memory.save", { content: "Staging is the upload folder", type: "fact" }))).toBe("Saved as m2 (fact).");
    expect(text(await r.call("memory.search", { query: "pdf reports" }))).toBe("[m1 preference] Use PDF for reports");
    expect(text(await r.call("memory.search", { query: "nonexistent zebra" }))).toBe("No matching memory.");
    expect((await items(a.id)).find((i) => i.ref === "m1")?.useCount).toBe(1); // a search hit counts as a use
    // refs are never reused, even after a removal
    expect(text(await r.call("memory.remove", { ref: "m2" }))).toBe("Removed m2.");
    expect(text(await r.call("memory.save", { content: "A third note", type: "fact" }))).toBe("Saved as m3 (fact).");
    t.startRuntime();
  });

  it("memory.update changes a note and refreshes its confirmation; memory.remove deletes; an unknown or foreign ref is MEMORY_ITEM_UNKNOWN", async () => {
    const a = await persistent();
    const other = await persistent();
    const r = await handRun(a.id);
    await r.call("memory.save", { content: "first note", type: "fact" });
    await r.call("memory.save", { content: "second note", type: "lesson" });
    const before = (await items(a.id))[0];
    await new Promise((x) => setTimeout(x, 20));
    expect(text(await r.call("memory.update", { ref: "m1", content: "first note, edited", type: "preference" }))).toBe("Updated m1.");
    const after = (await items(a.id))[0];
    expect(after).toMatchObject({ content: "first note, edited", type: "preference", lastChangedBy: "agent" });
    expect(Date.parse(after?.lastConfirmedAt ?? "")).toBeGreaterThan(Date.parse(before?.lastConfirmedAt ?? ""));
    expect(errOf(await r.call("memory.update", { ref: "m1" }))).toMatch(/INVALID_INPUT|failed|denied/); // needs a content or a type
    expect(text(await r.call("memory.remove", { ref: "m2" }))).toBe("Removed m2.");
    expect(errOf(await r.call("memory.update", { ref: "m99", content: "x" }))).toBe('MEMORY_ITEM_UNKNOWN: No memory note "m99" of yours.');
    // another agent's note is invisible
    const o = await handRun(other.id);
    await o.call("memory.save", { content: "other agent's note", type: "fact" });
    expect(errOf(await r.call("memory.remove", { ref: "m1" }))).not.toMatch(/MEMORY_ITEM_UNKNOWN/); // its own m1 exists
    const foreign = await handRun(a.id);
    expect(errOf(await foreign.call("memory.update", { ref: "m3", content: "x" }))).toBe('MEMORY_ITEM_UNKNOWN: No memory note "m3" of yours.');
    const actions = (await t.h.sql.query<Record<string, unknown>>("SELECT action FROM nexus.audit_records WHERE target_id = $1 AND action LIKE 'memory.%' ORDER BY at", [a.id])).rows.map((x) => x["action"]);
    expect(actions).toEqual(expect.arrayContaining(["memory.item_created", "memory.item_updated", "memory.item_removed"]));
    t.startRuntime();
  });

  it("script memory-edit: update m1, remove m2, then m99 fails — and the run still completes", async () => {
    const a = await persistent();
    const r = await handRun(a.id);
    await r.call("memory.save", { content: "keep me", type: "fact" });
    await r.call("memory.save", { content: "drop me", type: "fact" });
    t.startRuntime();
    const done = await run(a.id, "script:memory-edit");
    expect(done.detail.state).toBe("completed");
    expect((await items(a.id)).map((i) => [i.ref, i.content])).toEqual([["m1", "When X fails, do Z instead"]]);
    const inv = await invocations(done.id);
    expect(inv.map((i) => `${i.toolKey}:${i.status}`)).toEqual(["memory.update:succeeded", "memory.remove:succeeded", "memory.update:failed"]);
    expect(inv[2]?.error?.code).toBe("MEMORY_ITEM_UNKNOWN");
  });

  it("memory mode none: no rules 11–13, no layer, no memory tools; persistent with no notes: no layer; switching to none keeps the rows but omits them (FR-045)", async () => {
    const none = await t.agent({ memoryMode: "none", toolKeys: ["clock.now", "memory.save"] });
    const n = await run(none.id, "script:prompt-echo hi");
    const nrec = await promptOf(n.id);
    expect(nrec.system).not.toContain("11. Before the task");
    expect(nrec.layers.map((l) => l.kind)).not.toContain("memory");
    expect(nrec.toolsSent).not.toContain("memory.save");

    const p = await persistent();
    const empty = await run(p.id, "script:prompt-echo hi");
    expect((await promptOf(empty.id)).layers.map((l) => l.kind)).not.toContain("memory");
    const r = await handRun(p.id);
    await r.call("memory.save", { content: "a kept note", type: "fact" });
    t.startRuntime();
    expect((await promptOf((await run(p.id, "script:prompt-echo hi")).id)).layers.map((l) => l.kind)).toContain("memory");
    const cur = (await t.c.get<{ version: number }>(`/agents/${p.id}`)).body;
    expect((await t.c.patch(`/agents/${p.id}`, { ifVersion: cur.version, memoryMode: "none" })).status).toBe(200);
    expect(await items(p.id)).toHaveLength(1); // kept
    const after = await promptOf((await run(p.id, "script:prompt-echo hi")).id);
    expect(after.system).not.toContain("a kept note");
    expect(after.layers.map((l) => l.kind)).not.toContain("memory");
  });

  it("a conversation turn saves with origin conversation", async () => {
    const a = await persistent();
    const r = await handRun(a.id);
    await r.call("memory.save", { content: "seed", type: "fact" });
    t.startRuntime();
    const conv = await createConversation(t.c, a.id, "script:lesson-save go");
    await waitForIdle(t.c, conv.conversation.id);
    const saved = (await items(a.id)).find((i) => i.content === "When X fails, do Y");
    expect(saved?.origin).toMatchObject({ kind: "conversation", conversationId: conv.conversation.id });
    expect(saved?.sourceExecutionId).toBe(conv.turn.id);
  });
});
