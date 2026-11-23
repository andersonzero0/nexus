import type { PromptTestCreated, PromptTestView } from "@nexus/contracts";
import { seedRunningDesktopEnvironment } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PromptTestsService } from "../../src/modules/prompt/prompt-tests.service.js";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";

let t: ConversationHarness;
let agentId: string;
beforeAll(async () => {
  t = await startConversationHarness();
  const env = await seedRunningDesktopEnvironment(t.h.sql, { name: "Test Machine" });
  const agent = await t.agent({ instructions: "Be careful.", toolKeys: ["clock.now", "calculator.evaluate", "desktop.mouse"] });
  agentId = agent.id;
  expect((await t.c.post("/grants", { agentId, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.input"] })).status).toBe(201);
  expect((await t.c.post("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true })).status).toBe(201);
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const poll = async (id: string, until: (v: PromptTestView) => boolean): Promise<PromptTestView> => {
  for (let i = 0; i < 300; i++) {
    const v = (await t.c.get<PromptTestView>(`/prompt-tests/${id}`)).body;
    if (until(v)) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("test did not reach the expected state");
};
const create = (body: unknown) => t.c.post<PromptTestCreated & { code?: string }>(`/agents/${agentId}/prompt/tests`, body);
const counts = async (): Promise<Record<string, number>> => {
  const out: Record<string, number> = {};
  for (const table of ["executions", "conversations", "tool_invocations", "execution_events", "transcript_entries"]) {
    out[table] = (await t.h.sql.query<Record<string, unknown>>(`SELECT count(*)::int AS n FROM nexus.${table}`)).rows[0]?.["n"] as number;
  }
  return out;
};

describe("prompt tests (FR-021, R18)", () => {
  it("runs a side-by-side test: queued → running → done, with a verdict for every proposed tool call", async () => {
    const before = await counts();
    const r = await create({ sampleMessage: "script:prompt-test-calls delete the old logs", configs: [{ label: "A", baseMode: "default" }, { label: "B", baseMode: "custom", customText: "Be very careful and ask first." }] });
    expect(r.status).toBe(202);
    expect(r.body.tests.map((x) => x.label)).toEqual(["A", "B"]);
    const [a, b] = await Promise.all(r.body.tests.map((x) => poll(x.id, (v) => v.state === "done" || v.state === "failed")));
    for (const v of [a, b]) {
      expect(v?.state).toBe("done");
      expect(v?.result?.text).toContain("I would check the time");
      expect(v?.result?.durationMs).toBeGreaterThanOrEqual(0);
      expect(v?.promptTokens).toBeGreaterThan(0);
      const verdicts = Object.fromEntries((v?.result?.toolCalls ?? []).map((c) => [c.name, c.verdict]));
      expect(verdicts).toEqual({ "clock.now": "will_run", "desktop.mouse": "would_ask_approval", "no.such.tool": "would_be_denied" });
      const unknown = v?.result?.toolCalls.find((c) => c.name === "no.such.tool");
      expect(unknown?.reason).toMatch(/no tool/i);
      expect(JSON.stringify(unknown?.input)).toContain("hunter2"); // masked only where the tool declares sensitive params
    }
    expect(a?.config.baseMode).toBe("default");
    expect(b?.config.baseMode).toBe("custom");
    // nothing but prompt_tests rows were created (SC-016)
    expect(await counts()).toEqual(before);
    // the audit trail records the test and the credential use, without the sample text or the key
    const audit = (await t.h.sql.query<Record<string, unknown>>("SELECT action, details FROM nexus.audit_records WHERE action IN ('agent.prompt_tested','provider.credential_used') AND details ? 'promptTestId' ORDER BY at")).rows;
    expect(audit.some((x) => x["action"] === "agent.prompt_tested")).toBe(true);
    expect(audit.some((x) => x["action"] === "provider.credential_used")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("delete the old logs");
  });

  it("a fifth concurrent test for the owner is refused with PROMPT_TEST_LIMIT", async () => {
    await t.stopRuntime(); // nothing claims the queued tests
    const first = await create({ sampleMessage: "script:prompt-test-calls a", configs: [{ label: "A", baseMode: "default" }, { label: "B", baseMode: "off" }] });
    const second = await create({ sampleMessage: "script:prompt-test-calls b", configs: [{ label: "A", baseMode: "default" }, { label: "B", baseMode: "off" }] });
    expect([first.status, second.status]).toEqual([202, 202]);
    const fifth = await create({ sampleMessage: "script:prompt-test-calls c", configs: [{ label: "A", baseMode: "default" }] });
    expect(fifth.status).toBe(409);
    expect(fifth.body.code).toBe("PROMPT_TEST_LIMIT");
    // the sweeper fails what is queued for more than 2 minutes with TIMEOUT, and deletes what is past its hour
    const svc = t.h.app.get(PromptTestsService);
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.prompt_tests SET created_at = now() - interval '3 minutes' WHERE state = 'queued'");
    const swept = await svc.sweep();
    expect(swept.timedOut).toBeGreaterThanOrEqual(4);
    const v = (await t.c.get<PromptTestView>(`/prompt-tests/${first.body.tests[0]?.id ?? ""}`)).body;
    expect(v).toMatchObject({ state: "failed", error: { code: "TIMEOUT" } });
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.prompt_tests SET expires_at = now() - interval '1 second' WHERE id = $1", [first.body.tests[0]?.id]);
    expect((await t.c.get(`/prompt-tests/${first.body.tests[0]?.id ?? ""}`)).status).toBe(404);
    expect((await svc.sweep()).deleted).toBeGreaterThanOrEqual(1);
    t.startRuntime();
  });

  it("claims only a queued test; the result needs the test's own token, which dies with the result", async () => {
    await t.stopRuntime();
    const r = await create({ sampleMessage: "script:prompt-test-calls z", configs: [{ label: "A", baseMode: "default" }] });
    const id = r.body.tests[0]?.id ?? "";
    const claim = await t.h.internal<{ testToken: string; system: string; tools: Array<{ key: string }>; transcript: unknown[]; timeoutMs: number }>("POST", `/prompt-tests/${id}/claim`, { runnerId: "r" }, t.h.runtimeToken);
    expect(claim.status).toBe(200);
    expect(claim.body.timeoutMs).toBe(60000);
    expect(claim.body.system).toContain("You work for the owner");
    expect(claim.body.tools.map((x) => x.key).sort()).toEqual(["calculator.evaluate", "clock.now", "desktop.mouse"]);
    expect(claim.body.transcript).toHaveLength(1);
    expect((await t.h.internal("POST", `/prompt-tests/${id}/claim`, { runnerId: "r2" }, t.h.runtimeToken)).body).toMatchObject({ code: "NOT_CLAIMABLE" });
    const result = { outcome: "done", text: "ok", toolCalls: [], usage: { inputTokens: 10, outputTokens: 2 }, durationMs: 5 };
    expect((await t.h.internal("POST", `/prompt-tests/${id}/result`, result, "wrong-token")).status).toBe(401);
    expect((await t.h.internal("POST", `/prompt-tests/${id}/result`, result, t.h.runtimeToken)).status).toBe(401); // the service token is not a test token
    expect((await t.h.internal("POST", `/prompt-tests/${id}/result`, result, claim.body.testToken)).status).toBe(204);
    expect((await t.h.internal("POST", `/prompt-tests/${id}/result`, result, claim.body.testToken)).status).toBe(401); // revoked
    expect((await t.c.get<PromptTestView>(`/prompt-tests/${id}`)).body).toMatchObject({ state: "done", result: { text: "ok" } });
    t.startRuntime();
  });

  it("validation: 1–2 configs, sample 1–4000 chars; another owner's test is a 404", async () => {
    expect((await create({ sampleMessage: "", configs: [{ label: "A", baseMode: "default" }] })).status).toBe(400);
    expect((await create({ sampleMessage: "x", configs: [] })).status).toBe(400);
    expect((await create({ sampleMessage: "x".repeat(4001), configs: [{ label: "A", baseMode: "default" }] })).status).toBe(400);
    expect((await t.h.client().get(`/prompt-tests/${crypto.randomUUID()}`)).status).toBe(401);
    expect((await t.c.get(`/prompt-tests/${crypto.randomUUID()}`)).status).toBe(404);
  });
});
