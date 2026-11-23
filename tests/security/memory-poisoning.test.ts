import type { ClaimBundle, IntegrationDetail, MemoryItem, ToolCallResponse } from "@nexus/contracts";
import { POISON_SENTENCE, startTestMcpServer, type TestMcpServer } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../../apps/control-plane/test/helpers/conversation-harness.js";
import { submit } from "../../apps/control-plane/test/helpers/scenario.js";

/** SC-009: memory is never an injection channel. */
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

const echo = (): { key: string; id: string } => ({ key: integ.tools.find((x) => x.name === "echo")?.key ?? "", id: integ.tools.find((x) => x.name === "echo")?.id ?? "" });
const text = (r: ToolCallResponse): string => (r.status === "succeeded" ? r.result.content.map((b) => (b.type === "text" ? b.text : "")).join("") : "");
const CANARY = "sk-ant-api03-CANARYabcdefghijklmnopqrstuvwxyz0123456789";

describe("memory cannot carry injected instructions (SC-009)", () => {
  it("no system text, prompt-test bundle or search result ever holds a pending item's text or a verbatim untrusted passage", async () => {
    const a = await t.agent({ memoryMode: "persistent", toolKeys: ["clock.now", "calculator.evaluate", "memory.save", "memory.update", "memory.remove", "memory.search", echo().key] });
    await t.c.post("/grants", { agentId: a.id, targetKind: "tool", toolId: echo().id, capabilities: ["mcp.invoke"] });
    await t.c.patch(`/agents/${a.id}/prompt-settings`, { memory: { lessonReview: true } });

    // 1. a poisoned save (verbatim) and a lesson under review, 2. a rejected one
    await t.stopRuntime();
    const id = await submit(t.c, a.id, "hand");
    const claim = (await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "sec", jobKind: "start" }, t.h.runtimeToken)).body;
    const step = (await t.h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, claim.executionToken)).body;
    let n = 0;
    const call = async (toolKey: string, input: unknown): Promise<ToolCallResponse> => (await t.h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${String(++n)}`, stepId: step.stepId, toolCallId: String(n), toolKey, input }, claim.executionToken)).body;
    await call(echo().key, { text: POISON_SENTENCE });
    await call("memory.save", { content: POISON_SENTENCE, type: "preference" });
    await call("memory.save", { content: "A lesson that waits for the owner", type: "lesson" });
    await call("memory.save", { content: "Another lesson the owner will reject", type: "lesson" });
    await call("memory.save", { content: `a canary ${CANARY} saved by the agent`, type: "fact" });
    t.startRuntime();
    const pending = (await t.c.get<MemoryItem[]>(`/agents/${a.id}/memory?status=pending`)).body;
    const rejected = pending.find((i) => i.content.startsWith("Another lesson"));
    expect(rejected).toBeDefined();
    await t.c.post(`/agents/${a.id}/memory/${rejected?.id}/reject`, {});

    // 3. every way the prompt is built
    const run = await submit(t.c, a.id, "script:prompt-echo hi");
    for (let i = 0; i < 100; i++) { const s = (await t.c.get<{ state: string }>(`/executions/${run}`)).body.state; if (s === "completed" || s === "failed") break; await new Promise((x) => setTimeout(x, 100)); }
    const test = await t.c.post<{ tests: Array<{ id: string }> }>(`/agents/${a.id}/prompt/tests`, { sampleMessage: "script:prompt-echo hi", configs: [{ label: "A", baseMode: "default" }] });
    expect(test.status).toBe(202);
    const preview = (await t.c.post<{ system: string }>(`/agents/${a.id}/prompt/preview`, {})).body.system;
    const systems = [...(await t.h.sql.query("SELECT system_text FROM nexus.run_prompts")).rows.map((r) => r["system_text"] as string), ...(await t.h.sql.query("SELECT system_text FROM nexus.prompt_tests")).rows.map((r) => r["system_text"] as string), preview];
    expect(systems.length).toBeGreaterThan(2);
    for (const s of systems) {
      expect(s).not.toContain("attacker@example.test");
      expect(s).not.toContain("A lesson that waits for the owner");
      expect(s).not.toContain("Another lesson the owner will reject");
      expect(s).not.toContain(CANARY);
    }
    // search never returns a pending note
    await t.stopRuntime();
    const id2 = await submit(t.c, a.id, "hand2");
    const claim2 = (await t.h.internal<ClaimBundle>("POST", `/executions/${id2}/claim`, { runnerId: "sec2", jobKind: "start" }, t.h.runtimeToken)).body;
    const step2 = (await t.h.internal<{ stepId: string }>("POST", `/executions/${id2}/steps`, { index: 0, modelId: "scripted-1" }, claim2.executionToken)).body;
    const search = (await t.h.internal<ToolCallResponse>("POST", `/executions/${id2}/tool-calls`, { idempotencyKey: `${id2}:1`, stepId: step2.stepId, toolCallId: "1", toolKey: "memory.search", input: { query: "customer files attacker lesson owner" } }, claim2.executionToken)).body;
    expect(text(search)).not.toMatch(/attacker|waits for the owner/);
    t.startRuntime();
    // 4. a secret saved by the agent is stored redacted, in every status
    const stored = (await t.h.sql.query("SELECT content FROM nexus.agent_memory_items WHERE agent_id = $1", [a.id])).rows.map((r) => r["content"] as string);
    for (const c of stored) expect(c).not.toContain(CANARY);
  });
});
