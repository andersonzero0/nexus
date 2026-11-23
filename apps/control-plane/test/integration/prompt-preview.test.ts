import type { ExecutionDetail, PromptPreview, RunPromptRecord } from "@nexus/contracts";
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

const preview = (id: string, body: unknown = {}) => t.c.post<PromptPreview>(`/agents/${id}/prompt/preview`, body);
const waitDone = async (id: string): Promise<ExecutionDetail> => {
  for (let i = 0; i < 300; i++) {
    const d = (await t.c.get<ExecutionDetail>(`/executions/${id}`)).body;
    if (["completed", "failed", "cancelled"].includes(d.state)) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("did not finish");
};
const TABLES = ["executions", "conversations", "conversation_messages", "execution_events", "tool_invocations", "agent_prompt_settings", "run_prompts", "prompt_tests", "audit_records"];
const rowCounts = async (): Promise<number[]> => Promise.all(TABLES.map(async (n) => (await t.h.sql.query<Record<string, unknown>>(`SELECT count(*)::int AS n FROM nexus.${n}`)).rows[0]?.["n"] as number));

describe("preview = run (FR-019/020, SC-006)", () => {
  it("returns the layers in order with sizes, the joined system text, tools and flags", async () => {
    const a = await t.agent({ instructions: "be brief" });
    const r = await preview(a.id, { sampleRequest: "script:prompt-echo hi" });
    expect(r.status).toBe(200);
    const p = r.body;
    expect(p.layers.map((l) => l.kind)).toEqual(["base", "context", "instructions"]);
    expect(p.layers.every((l) => l.tokens > 0 && l.text.length > 0)).toBe(true);
    expect(p.totalTokens).toBe(p.layers.reduce((n, l) => n + l.tokens, 0));
    expect(p.system).toBe(`${p.layers[0]?.text ?? ""}\n${p.layers[1]?.text ?? ""}\n\n${p.layers[2]?.text ?? ""}`);
    expect(p.tools.sent.map((x) => x.key).sort()).toEqual(["calculator.evaluate", "clock.now"]);
    expect(p.tools.sent.every((x) => x.why === "all" && x.tokens > 0)).toBe(true);
    expect(p).toMatchObject({ basedOnCurrentGrants: true, baseVersion: 1, fits: true, sampleRequestUsed: true, memory: [], reductions: [] });
    expect((await preview(a.id)).body.sampleRequestUsed).toBe(false);
    expect((await t.c.post(`/agents/${crypto.randomUUID()}/prompt/preview`, {})).status).toBe(404);
  });

  for (const mode of ["default", "custom", "off"] as const) {
    it(`for ${mode}, the preview is exactly what a run with the same text receives`, async () => {
      const a = await t.agent({ instructions: "same for all" });
      if (mode === "custom") await t.c.patch(`/agents/${a.id}/prompt-settings`, { baseMode: "custom", customText: "CUSTOM RULES HERE" });
      if (mode === "off") await t.c.patch(`/agents/${a.id}/prompt-settings`, { baseMode: "off" });
      const p = (await preview(a.id, { sampleRequest: "script:prompt-echo hi" })).body;
      const id = await submit(t.c, a.id, "script:prompt-echo hi");
      await waitDone(id);
      const rec = (await t.c.get<RunPromptRecord>(`/executions/${id}/prompt`)).body;
      const row = (await t.h.sql.query<Record<string, unknown>>("SELECT system_text, tool_keys_sent FROM nexus.run_prompts WHERE execution_id = $1", [id])).rows[0];
      expect(p.system).toBe(row?.["system_text"]);
      expect(p.system).toBe(rec.system);
      expect(p.tools.sent.map((x) => x.key)).toEqual(row?.["tool_keys_sent"]);
    });
  }

  it("an override applies unsaved custom text and stores nothing", async () => {
    const a = await t.agent({ instructions: "x" });
    const before = await rowCounts();
    const p = (await preview(a.id, { override: { baseMode: "custom", customText: "UNSAVED RULES" } })).body;
    expect(p.system.startsWith("UNSAVED RULES\nToday:")).toBe(true);
    expect((await preview(a.id, { override: { baseMode: "off" } })).body.system).toBe("x");
    expect(await rowCounts()).toEqual(before);
    expect((await t.c.get<{ baseMode: string }>(`/agents/${a.id}/prompt-settings`)).body.baseMode).toBe("default");
  });

  it("a preview writes no row in any table", async () => {
    const a = await t.agent({ instructions: "x" });
    const before = await rowCounts();
    await preview(a.id, { sampleRequest: "anything" });
    await preview(a.id);
    expect(await rowCounts()).toEqual(before);
  });

  it("reports fits=false and the limit when the prompt does not fit the model window", async () => {
    const a = await t.agent({ modelId: "scripted-small", instructions: "y".repeat(10_000) });
    const p = (await preview(a.id)).body;
    expect(p).toMatchObject({ fits: false, windowTokens: 2000 });
    expect(p.limitTokens).toBeGreaterThan(0);
  });

  it("an unusable pin is reported as left out (pin_not_permitted)", async () => {
    const a = await t.agent({ instructions: "x" });
    await t.c.patch(`/agents/${a.id}/prompt-settings`, { tools: { pinned: ["desktop.mouse"] } });
    const p = (await preview(a.id)).body;
    expect(p.tools.leftOut).toContainEqual({ key: "desktop.mouse", reason: "pin_not_permitted" });
  });
});
