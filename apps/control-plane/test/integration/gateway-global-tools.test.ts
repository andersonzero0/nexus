import type { ToolCallResponse } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
});
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

async function setup(over: Record<string, unknown> = {}) {
  const c = h.client();
  const r = await c.post("/auth/login", { passphrase: "correct horse battery staple" });
  const client = r.status === 204 ? c : await loggedInClient(h);
  const provider = (await client.get<Array<{ id: string }>>("/providers")).body[0] ?? (await scriptedProvider(client));
  const agent = await createAgent(client, provider as never, over);
  const executionId = await submit(client, agent.id);
  const { bundle, stepId } = await claimAndStartStep(h, executionId);
  const call = (toolCallId: string, toolKey: string, input: unknown) =>
    h.internal<ToolCallResponse>("POST", `/executions/${executionId}/tool-calls`, { idempotencyKey: `${executionId}:${toolCallId}`, stepId, toolCallId, toolKey, input }, bundle.executionToken);
  const events = async () => {
    const r = await client.get<Array<{ type: string; seq: number; payload: Record<string, unknown> }>>(`/executions/${executionId}/events`);
    if (r.status !== 200) throw new Error(`events failed: ${String(r.status)} ${r.text}`);
    return r.body;
  };
  return { client, executionId, bundle, stepId, call, events };
}

describe("Tool Gateway — global tools (US1)", () => {
  it("executes an assigned global tool and records requested → authorized → executing → succeeded", async () => {
    const { call, events, bundle } = await setup();
    expect(bundle.tools.map((t) => t.key).sort()).toEqual(["calculator.evaluate", "clock.now"]);
    const res = await call("c1", "calculator.evaluate", { expression: "0.17 * 2340" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "succeeded", truncated: false, result: { content: [{ type: "text", text: "397.8" }] } });
    const types = (await events()).map((e) => e.type);
    for (const t of ["tool.requested", "tool.authorized", "tool.executing", "tool.succeeded"]) expect(types).toContain(t);
    expect(types.indexOf("tool.requested")).toBeLessThan(types.indexOf("tool.authorized"));
    const seqs = (await events()).map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1)); // gap-free
  });

  it("never re-executes a call with the same idempotency key", async () => {
    const { call, events } = await setup();
    const a = await call("dup", "clock.now", { timezone: "UTC" });
    const b = await call("dup", "clock.now", { timezone: "UTC" });
    expect(a.body).toMatchObject({ status: "succeeded" });
    expect(b.body).toEqual(a.body);
    expect((await events()).filter((e) => e.type === "tool.executing")).toHaveLength(1);
  });

  it("answers an outcome_unknown call with failed OUTCOME_UNKNOWN instead of re-running it", async () => {
    const { call, executionId } = await setup();
    const first = await call("ou", "clock.now", {});
    expect(first.body).toMatchObject({ status: "succeeded" });
    await h.sql.query(`UPDATE nexus.tool_invocations SET status = 'outcome_unknown' WHERE idempotency_key = $1`, [`${executionId}:ou`]);
    const again = await call("ou", "clock.now", {});
    expect(again.body).toMatchObject({ status: "failed", error: { code: "OUTCOME_UNKNOWN" } });
  });

  it("denies a tool that is not assigned to the agent, emits tool.denied and audits operation.denied", async () => {
    const { call, events, executionId } = await setup();
    const res = await call("d1", "browser.navigate", { url: "https://example.com" });
    expect(res.body).toMatchObject({ status: "denied" });
    expect((await events()).some((e) => e.type === "tool.denied")).toBe(true);
    const audit = await h.sql.query(`SELECT outcome FROM nexus.audit_records WHERE action = 'operation.denied' AND execution_id = $1`, [executionId]);
    expect(audit.rows).toEqual([{ outcome: "denied" }]);
  });

  it("denies an unknown tool", async () => {
    const { call } = await setup();
    expect((await call("u1", "no.such.tool", {})).body).toMatchObject({ status: "denied" });
  });

  it("rejects input that violates the tool schema with failed INVALID_INPUT", async () => {
    const { call } = await setup();
    const res = await call("i1", "calculator.evaluate", { expression: 42 });
    expect(res.body).toMatchObject({ status: "failed", error: { code: "INVALID_INPUT" } });
  });

  it("reports a tool-level failure (injection string) as failed, never evaluating it", async () => {
    const { call } = await setup();
    const res = await call("inj", "calculator.evaluate", { expression: "process.exit(1)" });
    expect(res.body).toMatchObject({ status: "failed", error: { code: "TOOL_ERROR" } });
  });

  it("returns cancelled for new calls once cancellation was requested", async () => {
    const { call, client, executionId } = await setup();
    const cancel = await client.post(`/executions/${executionId}/cancel`);
    expect(cancel.status).toBe(202);
    expect((await call("x1", "clock.now", {})).body).toMatchObject({ status: "cancelled" });
  });

  it("fails calls with LIMIT_REACHED once the duration limit is exceeded", async () => {
    const { call, executionId } = await setup();
    await h.sql.query(`UPDATE nexus.executions SET started_at = now() - interval '3 hours' WHERE id = $1`, [executionId]);
    expect((await call("l1", "clock.now", {})).body).toMatchObject({ status: "failed", error: { code: "LIMIT_REACHED" } });
  });

  it("rejects an idempotency key that does not match the execution and tool call ids", async () => {
    const { executionId, bundle, stepId } = await setup();
    const r = await h.internal("POST", `/executions/${executionId}/tool-calls`, { idempotencyKey: "someone-else:1", stepId, toolCallId: "1", toolKey: "clock.now", input: {} }, bundle.executionToken);
    expect(r.status).toBe(400);
  });
});
