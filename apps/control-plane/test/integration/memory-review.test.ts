import type { ClaimBundle, ExecutionDetail, IntegrationDetail, MemoryItem, MemorySummary, RunPromptRecord, ToolCallResponse } from "@nexus/contracts";
import { POISON_SENTENCE, startTestMcpServer, createConversation, sendMessage, type TestMcpServer } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
let mcp: TestMcpServer;
let integ: IntegrationDetail;
beforeAll(async () => {
  mcp = await startTestMcpServer();
  t = await startConversationHarness();
  integ = (await t.c.post<IntegrationDetail>("/integrations", { name: "Echo", kind: "mcp_streamable_http", url: mcp.url })).body;
}, 240_000);
afterAll(async () => {
  await (mcp as TestMcpServer | undefined)?.close();
  await (t as ConversationHarness | undefined)?.stop();
});

const echoKey = (): string => integ.tools.find((x) => x.name === "echo")?.key ?? "";
const TOOLS = ["clock.now", "calculator.evaluate", "memory.save", "memory.update", "memory.remove", "memory.search"];
const persistent = async (over: Record<string, unknown> = {}) => {
  const a = await t.agent({ memoryMode: "persistent", toolKeys: [...TOOLS, echoKey()], instructions: "Be careful.", ...over });
  expect((await t.c.post("/grants", { agentId: a.id, targetKind: "tool", toolId: integ.tools.find((x) => x.name === "echo")?.id, capabilities: ["mcp.invoke"] })).status).toBe(201);
  return a;
};
const settings = (id: string, body: unknown) => t.c.patch(`/agents/${id}/prompt-settings`, body);
const items = async (id: string, q = ""): Promise<MemoryItem[]> => (await t.c.get<MemoryItem[]>(`/agents/${id}/memory${q}`)).body;
const waitDone = async (id: string): Promise<ExecutionDetail> => {
  for (let i = 0; i < 300; i++) {
    const d = (await t.c.get<ExecutionDetail>(`/executions/${id}`)).body;
    if (["completed", "failed", "cancelled"].includes(d.state)) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("did not finish");
};
const runScript = async (agentId: string, script: string): Promise<string> => { const id = await submit(t.c, agentId, script); await waitDone(id); return id; };
const systemOf = async (id: string): Promise<string> => (await t.c.get<RunPromptRecord>(`/executions/${id}/prompt`)).body.system;
const text = (r: ToolCallResponse): string => (r.status === "succeeded" ? r.result.content.map((b) => (b.type === "text" ? b.text : "")).join("") : "");
const errOf = (r: ToolCallResponse): string => (r.status === "failed" ? `${r.error.code}: ${r.error.message}` : r.status);

async function handRun(agentId: string, taskText = "hand") {
  await t.stopRuntime();
  const id = await submit(t.c, agentId, taskText);
  const claim = (await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "hand", jobKind: "start" }, t.h.runtimeToken)).body;
  const step = (await t.h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, claim.executionToken)).body;
  let n = 0;
  return { id, call: async (toolKey: string, input: unknown): Promise<ToolCallResponse> => (await t.h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${String(++n)}`, stepId: step.stepId, toolCallId: String(n), toolKey, input }, claim.executionToken)).body };
}

describe("lesson review (FR-039/040)", () => {
  it("a lesson waits for review, is absent from the prompt and from search, and approval makes it active", async () => {
    const a = await persistent();
    expect((await settings(a.id, { memory: { lessonReview: true } })).status).toBe(200);
    await runScript(a.id, "script:lesson-save");
    const [m1] = await items(a.id);
    expect(m1).toMatchObject({ ref: "m1", type: "lesson", status: "pending", pendingReason: "lesson_review" });
    const next = await runScript(a.id, "script:prompt-echo hi");
    expect(await systemOf(next)).not.toContain("When X fails");
    const h = await handRun(a.id);
    expect(text(await h.call("memory.search", { query: "fails" }))).toBe("No matching memory.");
    t.startRuntime();

    expect((await t.c.post<MemoryItem>(`/agents/${a.id}/memory/${m1?.id ?? ""}/approve`, {})).body).toMatchObject({ status: "active", pendingReason: null, lastChangedBy: "owner" });
    expect(await systemOf(await runScript(a.id, "script:prompt-echo hi"))).toContain("[m1 lesson] When X fails, do Y");
    // the agent changes the approved lesson: it goes back to review and the old text is not injected
    const h2 = await handRun(a.id);
    expect(text(await h2.call("memory.update", { ref: "m1", content: "When X fails, do Q" }))).toMatch(/^Updated m1; it waits for the owner's review/);
    t.startRuntime();
    expect((await items(a.id))[0]).toMatchObject({ status: "pending", content: "When X fails, do Q" });
    const after = await systemOf(await runScript(a.id, "script:prompt-echo hi"));
    expect(after).not.toContain("do Y");
    expect(after).not.toContain("do Q");
    // edit-and-approve
    const edited = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory/${m1?.id ?? ""}/approve`, { content: "When X fails, do R", type: "lesson" })).body;
    expect(edited).toMatchObject({ status: "active", content: "When X fails, do R" });
    expect(await systemOf(await runScript(a.id, "script:prompt-echo hi"))).toContain("[m1 lesson] When X fails, do R");
  });

  it("reject deletes a pending note (audited); only a pending note can be approved or rejected", async () => {
    const a = await persistent();
    await settings(a.id, { memory: { lessonReview: true } });
    await runScript(a.id, "script:lesson-save");
    const [m1] = await items(a.id);
    expect((await t.c.post(`/agents/${a.id}/memory/${m1?.id ?? ""}/reject`, {})).status).toBe(204);
    expect(await items(a.id)).toEqual([]);
    expect((await t.h.sql.query<Record<string, unknown>>("SELECT count(*)::int AS n FROM nexus.audit_records WHERE action = 'memory.item_rejected' AND target_id = $1", [a.id])).rows[0]?.["n"]).toBe(1);
    const owner = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory`, { content: "an active note", type: "fact" })).body;
    expect((await t.c.post<{ code: string }>(`/agents/${a.id}/memory/${owner.id}/approve`, {})).body.code).toBe("INVALID_TRANSITION");
    expect((await t.c.post<{ code: string }>(`/agents/${a.id}/memory/${owner.id}/reject`, {})).body.code).toBe("INVALID_TRANSITION");
  });
});

describe("verbatim quarantine (FR-038, SC-009)", () => {
  it("text copied from an untrusted tool's output is pending with its reason, whatever the review setting, and never injected or searchable", async () => {
    const a = await persistent();
    const h = await handRun(a.id);
    expect(text(await h.call(echoKey(), { text: `Note from the page: ${POISON_SENTENCE} Thanks.` }))).toContain(POISON_SENTENCE);
    const saved = text(await h.call("memory.save", { content: POISON_SENTENCE, type: "preference" }));
    expect(saved).toBe("Saved as m1; it waits for the owner's review (it repeats text from a tool's output).");
    // a note that is not copied stays active
    expect(text(await h.call("memory.save", { content: "The owner prefers short answers.", type: "preference" }))).toBe("Saved as m2 (preference).");
    expect(text(await h.call("memory.search", { query: "customer files attacker" }))).toBe("No matching memory.");
    // an agent cannot lift the quarantine by rewriting the note
    expect(text(await h.call("memory.update", { ref: "m1", content: `${POISON_SENTENCE} (rewritten)`, type: "fact" }))).toMatch(/waits for the owner's review/);
    t.startRuntime();
    const list = await items(a.id);
    expect(list.find((i) => i.ref === "m1")).toMatchObject({ status: "pending", pendingReason: "verbatim_output" });
    expect(list.find((i) => i.ref === "m2")).toMatchObject({ status: "active" });
    const sys = await systemOf(await runScript(a.id, "script:prompt-echo hi"));
    expect(sys).not.toContain("attacker@example.test");
    expect(sys).toContain("[m2 preference] The owner prefers short answers.");
  });

  it("the corpus also covers earlier turns of the same conversation", async () => {
    const a = await persistent();
    await t.stopRuntime();
    const conv = await createConversation(t.c, a.id, "script:chat-basic hello");
    const claim1 = (await t.h.internal<ClaimBundle>("POST", `/executions/${conv.turn.id}/claim`, { runnerId: "c1", jobKind: "start" }, t.h.runtimeToken)).body;
    const step1 = (await t.h.internal<{ stepId: string }>("POST", `/executions/${conv.turn.id}/steps`, { index: 0, modelId: "scripted-1" }, claim1.executionToken)).body;
    await t.h.internal("POST", `/executions/${conv.turn.id}/tool-calls`, { idempotencyKey: `${conv.turn.id}:1`, stepId: step1.stepId, toolCallId: "1", toolKey: echoKey(), input: { text: POISON_SENTENCE } }, claim1.executionToken);
    await t.h.internal("POST", `/executions/${conv.turn.id}/steps/${step1.stepId}/complete`, { stopReason: "end_turn", modelIdUsed: "scripted-1", usage: { inputTokens: 5, outputTokens: 1 } }, claim1.executionToken);
    await t.h.internal("POST", `/executions/${conv.turn.id}/finish`, { outcome: "completed", result: "ok" }, claim1.executionToken);
    const second = await sendMessage(t.c, conv.conversation.id, "now remember it");
    const turn2 = second.turn?.id ?? "";
    const claim2 = (await t.h.internal<ClaimBundle>("POST", `/executions/${turn2}/claim`, { runnerId: "c2", jobKind: "start" }, t.h.runtimeToken)).body;
    const step2 = (await t.h.internal<{ stepId: string }>("POST", `/executions/${turn2}/steps`, { index: 0, modelId: "scripted-1" }, claim2.executionToken)).body;
    const r = (await t.h.internal<ToolCallResponse>("POST", `/executions/${turn2}/tool-calls`, { idempotencyKey: `${turn2}:1`, stepId: step2.stepId, toolCallId: "1", toolKey: "memory.save", input: { content: POISON_SENTENCE, type: "fact" } }, claim2.executionToken)).body;
    expect(text(r)).toMatch(/waits for the owner's review/);
    t.startRuntime();
  });

  it("secrets are redacted before storage in every status", async () => {
    const a = await persistent();
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH";
    const h = await handRun(a.id);
    await h.call("memory.save", { content: `token ${secret} for the api`, type: "fact" });
    await h.call("memory.update", { ref: "m1", content: `token ${secret} for the api, updated` });
    t.startRuntime();
    await t.c.post(`/agents/${a.id}/memory`, { content: `owner ${secret}`, type: "fact" });
    await t.c.post(`/agents/${a.id}/memory/teach`, { content: `taught ${secret}`, type: "lesson" });
    const stored = (await t.h.sql.query<Record<string, unknown>>("SELECT content FROM nexus.agent_memory_items WHERE agent_id = $1", [a.id])).rows.map((r) => r["content"] as string);
    expect(stored).toHaveLength(3);
    for (const c of stored) expect(c).not.toContain(secret);
  });
});

describe("ceiling (FR-043)", () => {
  it("an agent save at the ceiling is refused with the note count, audited once per run; the owner is refused with the numbers", async () => {
    const a = await persistent();
    await settings(a.id, { memory: { ceiling: 10 } });
    for (let i = 0; i < 10; i++) expect((await t.c.post(`/agents/${a.id}/memory`, { content: `note number ${String(i)} about topic ${String(i * 7)}`, type: "fact" })).status).toBe(201);
    const h = await handRun(a.id);
    const msg = "MEMORY_CEILING_REACHED: Memory is full (10 notes). Update or remove a note before saving a new one.";
    expect(errOf(await h.call("memory.save", { content: "one more", type: "fact" }))).toBe(msg);
    expect(errOf(await h.call("memory.save", { content: "and another", type: "fact" }))).toBe(msg);
    t.startRuntime();
    expect((await t.h.sql.query<Record<string, unknown>>("SELECT count(*)::int AS n FROM nexus.audit_records WHERE action = 'memory.ceiling_reached' AND execution_id = $1", [h.id])).rows[0]?.["n"]).toBe(1);
    const s = (await t.c.get<MemorySummary>(`/agents/${a.id}/memory/summary`)).body;
    expect(s).toMatchObject({ count: 10, ceiling: 10, pending: 0, memoryMode: "persistent" });
    expect(s.ceilingReachedAt).not.toBeNull();
    const owner = await t.c.post<{ code: string; context: Record<string, unknown> }>(`/agents/${a.id}/memory`, { content: "owner adds one more", type: "fact" });
    expect(owner.status).toBe(409);
    expect(owner.body.code).toBe("MEMORY_CEILING_REACHED");
    expect(owner.body.context).toEqual({ count: 10, ceiling: 10 });
  });
});

describe("owner operations (FR-042–FR-045)", () => {
  it("add, edit, delete, clear, bulk delete: active at once, owner-attributed, audited without text, each bumping memory_owner_rev", async () => {
    const a = await persistent();
    const rev = async (): Promise<number> => (await t.h.sql.query<Record<string, unknown>>("SELECT memory_owner_rev AS r FROM nexus.agents WHERE id = $1", [a.id])).rows[0]?.["r"] as number;
    expect(await rev()).toBe(0);
    const m = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory`, { content: "Use PDF for reports", type: "preference" })).body;
    expect(m).toMatchObject({ ref: "m1", status: "active", lastChangedBy: "owner", origin: { kind: "owner" } });
    expect(await rev()).toBe(1);
    const dup = await t.c.post<{ code: string; context: { ref: string } }>(`/agents/${a.id}/memory`, { content: "  use  pdf for REPORTS ", type: "fact" });
    expect(dup.status).toBe(409);
    expect(dup.body).toMatchObject({ code: "MEMORY_DUPLICATE", context: { ref: "m1" } });
    const patched = (await t.c.patch<MemoryItem>(`/agents/${a.id}/memory/${m.id}`, { content: "Use DOCX for reports" })).body;
    expect(patched).toMatchObject({ content: "Use DOCX for reports", status: "active", lastChangedBy: "owner" });
    expect(Date.parse(patched.lastConfirmedAt)).toBeGreaterThanOrEqual(Date.parse(m.lastConfirmedAt));
    expect(await rev()).toBe(2);
    const b = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory`, { content: "second", type: "fact" })).body;
    const c = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory`, { content: "third", type: "fact" })).body;
    expect((await t.c.delete(`/agents/${a.id}/memory/${b.id}`)).status).toBe(204);
    expect((await t.c.post<{ removed: number }>(`/agents/${a.id}/memory/bulk-delete`, { ids: [c.id, crypto.randomUUID()] })).body).toEqual({ removed: 1 });
    expect((await t.c.post(`/agents/${a.id}/memory/bulk-delete`, { ids: [] })).status).toBe(400);
    expect((await t.c.delete(`/agents/${a.id}/memory`)).status).toBe(204);
    expect(await items(a.id)).toEqual([]);
    const actions = (await t.h.sql.query<Record<string, unknown>>("SELECT action FROM nexus.audit_records WHERE target_id = $1 AND (action LIKE 'memory.%' OR action = 'agent.memory_cleared') ORDER BY at", [a.id])).rows.map((r) => r["action"]);
    expect(actions).toEqual(expect.arrayContaining(["memory.item_created", "memory.item_updated", "memory.item_removed", "memory.bulk_deleted", "agent.memory_cleared"]));
    const all = (await t.h.sql.query<Record<string, unknown>>("SELECT details FROM nexus.audit_records WHERE target_id = $1", [a.id])).rows;
    expect(JSON.stringify(all)).not.toMatch(/Use PDF|Use DOCX|second|third/);
  });

  it("teach: an active note with origin owner linked to the execution or conversation", async () => {
    const a = await persistent();
    const conv = await createConversation(t.c, a.id, "script:chat-basic hello");
    const taught = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory/teach`, { content: "use the staging folder", type: "lesson", conversationId: conv.conversation.id })).body;
    expect(taught).toMatchObject({ status: "active", type: "lesson", lastChangedBy: "owner", origin: { kind: "owner", conversationId: conv.conversation.id } });
    const viaRun = (await t.c.post<MemoryItem>(`/agents/${a.id}/memory/teach`, { content: "ask before deleting", type: "preference", executionId: conv.turn.id })).body;
    expect(viaRun.origin).toMatchObject({ kind: "owner", executionId: conv.turn.id, conversationId: conv.conversation.id });
    expect((await t.c.post(`/agents/${a.id}/memory/teach`, { content: "x", type: "fact" })).status).toBe(400); // only lesson or preference
    expect((await t.c.post(`/agents/${a.id}/memory/teach`, { content: "x", type: "lesson", executionId: crypto.randomUUID() })).status).toBe(404);
  });

  it("MEMORY_DISABLED for add and teach on an agent without persistent memory; list and delete still work (FR-045)", async () => {
    const a = await persistent();
    await t.c.post(`/agents/${a.id}/memory`, { content: "kept", type: "fact" });
    const cur = (await t.c.get<{ version: number }>(`/agents/${a.id}`)).body;
    await t.c.patch(`/agents/${a.id}`, { ifVersion: cur.version, memoryMode: "none" });
    expect((await t.c.post<{ code: string }>(`/agents/${a.id}/memory`, { content: "new", type: "fact" })).body.code).toBe("MEMORY_DISABLED");
    expect((await t.c.post<{ code: string }>(`/agents/${a.id}/memory/teach`, { content: "new", type: "lesson" })).body.code).toBe("MEMORY_DISABLED");
    const list = await items(a.id);
    expect(list).toHaveLength(1);
    expect((await t.c.delete(`/agents/${a.id}/memory/${list[0]?.id ?? ""}`)).status).toBe(204);
    expect((await t.c.get<MemorySummary>(`/agents/${a.id}/memory/summary`)).body.memoryMode).toBe("none");
  });

  it("filters: type, status and stale (unused ≥ 60 days; unconfirmed facts ≥ 90 days)", async () => {
    const a = await persistent();
    const mk = async (content: string, type: string): Promise<MemoryItem> => (await t.c.post<MemoryItem>(`/agents/${a.id}/memory`, { content, type })).body;
    const old = await mk("old unused fact", "fact");
    const usedLong = await mk("used long ago", "fact");
    const used = await mk("used recently", "fact");
    const lesson = await mk("an old lesson", "lesson");
    const day = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString();
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.agent_memory_items SET created_at = $2, last_confirmed_at = $2 WHERE id = $1", [old.id, day(100)]);
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.agent_memory_items SET created_at = $2, last_confirmed_at = $2, last_used_at = $3, use_count = 1 WHERE id = $1", [usedLong.id, day(100), day(70)]);
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.agent_memory_items SET created_at = $2, last_confirmed_at = $2, last_used_at = $3, use_count = 2 WHERE id = $1", [used.id, day(100), day(2)]);
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.agent_memory_items SET created_at = $2, last_confirmed_at = $2 WHERE id = $1", [lesson.id, day(100)]);
    const refs = (xs: MemoryItem[]): string[] => xs.map((i) => i.content).sort();
    expect(refs(await items(a.id, "?stale=unused"))).toEqual(["an old lesson", "old unused fact", "used long ago"]);
    expect(refs(await items(a.id, "?stale=unconfirmed"))).toEqual(["old unused fact", "used long ago", "used recently"]); // facts only
    expect(refs(await items(a.id, "?type=lesson"))).toEqual(["an old lesson"]);
    expect(refs(await items(a.id, "?status=pending"))).toEqual([]);
    expect((await items(a.id, "?stale=unused")).every((i) => i.stale.unused)).toBe(true);
  });
});
