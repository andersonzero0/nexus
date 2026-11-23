import type { ClaimBundle, ExecutionDetail, HeartbeatResponse, StepCompletionResponse } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";
import type { TestApiClient } from "@nexus/testkit";

let h: Harness;
let c: TestApiClient;
let provider: Awaited<ReturnType<typeof scriptedProvider>>;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  provider = await scriptedProvider(c);
});
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

const detail = async (id: string) => (await c.get<ExecutionDetail>(`/executions/${id}`)).body;
const eventsOf = async (id: string) => (await c.get<Array<{ type: string; seq: number; payload: Record<string, unknown> }>>(`/executions/${id}/events`)).body;

describe("claim", () => {
  it("claims once: queued → initializing, returns the bundle with only assigned+usable tools and the user task as transcript", async () => {
    const a2 = await createAgent(c, provider, { toolKeys: ["clock.now"], instructions: "be brief" });
    const id = await submit(c, a2.id, "hello");
    const claim = await h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "r1", jobKind: "start" }, h.runtimeToken);
    expect(claim.status).toBe(200);
    // spec 004: the system text is layered: base prompt + context line, then the owner's instructions unchanged at the end
    expect(claim.body.agent).toMatchObject({ name: a2.name, memoryItems: [], reminders: true });
    expect(claim.body.agent.instructions.startsWith("You work for the owner through the NEXUS platform.")).toBe(true);
    expect(claim.body.agent.instructions).toMatch(/\nToday: \w+, \d{4}-\d{2}-\d{2} \(.+\)\.\n\nbe brief$/);
    expect(claim.body.tools.map((t) => t.key)).toEqual(["clock.now"]);
    expect(claim.body.transcript).toEqual([{ role: "user", content: [{ type: "text", text: "hello" }] }]);
    expect(claim.body.model).toMatchObject({ providerKind: "scripted", modelId: "scripted-1", captureEnabled: true });
    expect(claim.body.leaseTtlS).toBe(15);
    expect((await detail(id)).state).toBe("initializing");
    const again = await h.internal<{ code: string }>("POST", `/executions/${id}/claim`, { runnerId: "r2", jobKind: "start" }, h.runtimeToken);
    expect(again).toMatchObject({ status: 409, body: { code: "NOT_CLAIMABLE" } });
  });

  it("requires the runtime service token; an execution token cannot claim", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    expect((await h.internal("POST", `/executions/${id}/claim`, { runnerId: "r", jobKind: "start" })).status).toBe(401);
    expect((await h.internal("POST", `/executions/${id}/claim`, { runnerId: "r", jobKind: "start" }, "wrong-token")).status).toBe(401);
  });

  it("fails the execution with PROVIDER_CREDENTIAL_MISSING when the credential vanished while queued, and audits credential use otherwise", async () => {
    const own = await scriptedProvider(c, "vanishing");
    const a = await createAgent(c, own, { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    await c.delete(`/providers/${own.id}`);
    const claim = await h.internal<{ code: string }>("POST", `/executions/${id}/claim`, { runnerId: "r", jobKind: "start" }, h.runtimeToken);
    expect(claim.status).toBe(422);
    expect(claim.body.code).toBe("PROVIDER_CREDENTIAL_MISSING");
    expect(await detail(id)).toMatchObject({ state: "failed", error: { code: "PROVIDER_CREDENTIAL_MISSING" } });

    const ok = await submit(c, (await createAgent(c, provider, { toolKeys: ["clock.now"] })).id);
    await h.internal("POST", `/executions/${ok}/claim`, { runnerId: "r", jobKind: "start" }, h.runtimeToken);
    const audit = await h.sql.query(`SELECT action FROM nexus.audit_records WHERE execution_id = $1`, [ok]);
    expect(audit.rows.map((r: { action: string }) => r.action)).toContain("credential.used");
  });
});

describe("a full run (claim → steps → tools → finish)", () => {
  it("walks queued → initializing → running → completed with ordered, gap-free events and usage/cost", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["calculator.evaluate"] });
    const id = await submit(c, a.id, "compute");
    const { bundle, stepId } = await claimAndStartStep(h, id);
    const tok = bundle.executionToken;

    const hb = await h.internal<HeartbeatResponse>("POST", `/executions/${id}/heartbeat`, { runnerId: "runner-test" }, tok);
    expect(hb.body.controls).toEqual({ cancel: false, pause: false });
    expect(hb.body.limits.stepsLeft).toBe(50);

    const call = await h.internal<{ status: string }>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:t1`, stepId, toolCallId: "t1", toolKey: "calculator.evaluate", input: { expression: "1+1" } }, tok);
    expect(call.body.status).toBe("succeeded");

    const done = await h.internal<StepCompletionResponse>("POST", `/executions/${id}/steps/${stepId}/complete`, { stopReason: "tool_use", modelIdUsed: "scripted-1", usage: { inputTokens: 100, outputTokens: 20 } }, tok);
    expect(done.status).toBe(200);

    const t1 = await h.internal<{ version: number }>("POST", `/executions/${id}/transcript`, { expectedVersion: 1, entries: [{ role: "assistant", content: [{ type: "text", text: "thinking" }] }] }, tok);
    expect(t1.body.version).toBe(2);
    const conflict = await h.internal<{ code: string }>("POST", `/executions/${id}/transcript`, { expectedVersion: 1, entries: [{ role: "assistant", content: [{ type: "text", text: "dup" }] }] }, tok);
    expect(conflict).toMatchObject({ status: 409, body: { code: "VERSION_CONFLICT" } });

    const msg = await h.internal("POST", `/executions/${id}/events`, { events: [{ type: "agent.message", payload: { text: "result is 2" } }] }, tok);
    expect(msg.status).toBe(204);

    const fin = await h.internal("POST", `/executions/${id}/finish`, { outcome: "completed", result: "2" }, tok);
    expect(fin.status).toBe(204);

    const d = await detail(id);
    expect(d).toMatchObject({ state: "completed", activity: "finished", result: "2", stepCount: 1, usage: { inputTokens: 100, outputTokens: 20 } });
    expect(d.startedAt).not.toBeNull();
    expect(d.durationMs).not.toBeNull();

    const ev = await eventsOf(id);
    expect(ev.map((e) => e.seq)).toEqual(ev.map((_, i) => i + 1));
    const states = ev.filter((e) => e.type === "execution.state_changed").map((e) => `${String(e.payload["from"])}>${String(e.payload["to"])}`);
    expect(states).toEqual(["null>queued", "queued>initializing", "initializing>running", "running>completed"]);
    expect(ev.map((e) => e.type)).toEqual(expect.arrayContaining(["step.started", "model.call_started", "tool.requested", "tool.succeeded", "model.call_completed", "agent.message", "execution.result"]));
    expect((await c.get<unknown[]>(`/executions/${id}/steps`)).body).toHaveLength(1);
    const inv = (await c.get<Array<{ status: string; toolKey: string }>>(`/executions/${id}/tool-invocations`)).body;
    expect(inv).toMatchObject([{ status: "succeeded", toolKey: "calculator.evaluate" }]);

    // token revoked at terminal state
    expect((await h.internal("POST", `/executions/${id}/heartbeat`, { runnerId: "runner-test" }, tok)).status).toBe(401);
  });

  it("stops with LIMIT_REACHED (failed) when the step limit is hit while the model wants to continue", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now"], limits: { maxSteps: 1 } });
    const id = await submit(c, a.id);
    const { bundle, stepId } = await claimAndStartStep(h, id);
    const done = await h.internal<StepCompletionResponse>("POST", `/executions/${id}/steps/${stepId}/complete`, { stopReason: "tool_use", modelIdUsed: "scripted-1", usage: { inputTokens: 1, outputTokens: 1 } }, bundle.executionToken);
    expect(done.body.limitReached).toBe("max_steps");
    expect(await detail(id)).toMatchObject({ state: "failed", error: { code: "LIMIT_REACHED" } });
    expect((await eventsOf(id)).map((e) => e.type)).toEqual(expect.arrayContaining(["limit.reached", "execution.error"]));
  });

  it("does not discard a final answer when the last allowed step ends the run", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now"], limits: { maxSteps: 1 } });
    const id = await submit(c, a.id);
    const { bundle, stepId } = await claimAndStartStep(h, id);
    const done = await h.internal<StepCompletionResponse>("POST", `/executions/${id}/steps/${stepId}/complete`, { stopReason: "end_turn", modelIdUsed: "scripted-1", usage: { inputTokens: 1, outputTokens: 1 } }, bundle.executionToken);
    expect(done.body.limitReached).toBeUndefined();
    await h.internal("POST", `/executions/${id}/finish`, { outcome: "completed", result: "ok" }, bundle.executionToken);
    expect((await detail(id)).state).toBe("completed");
  });

  it("reports provider retries on the step and the timeline", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    const { bundle, stepId } = await claimAndStartStep(h, id);
    const r = await h.internal("POST", `/executions/${id}/steps/${stepId}/retry`, { attempt: 1, delayMs: 1000, error: { status: 529, code: "overloaded", message: "overloaded" } }, bundle.executionToken);
    expect(r.status).toBe(204);
    expect((await eventsOf(id)).find((e) => e.type === "model.retry_scheduled")?.payload).toMatchObject({ attempt: 1, delayMs: 1000 });
    expect((await c.get<Array<{ retries: number }>>(`/executions/${id}/steps`)).body[0]?.retries).toBe(1);
    // the contract allows at most 3 retries and a 5 s backoff cap
    expect((await h.internal("POST", `/executions/${id}/steps/${stepId}/retry`, { attempt: 4, delayMs: 1000, error: { code: "x", message: "x" } }, bundle.executionToken)).status).toBe(400);
    expect((await h.internal("POST", `/executions/${id}/steps/${stepId}/retry`, { attempt: 1, delayMs: 9000, error: { code: "x", message: "x" } }, bundle.executionToken)).status).toBe(400);
  });

  it("fails an execution with a provider error and records execution.error", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    const { bundle } = await claimAndStartStep(h, id);
    await h.internal("POST", `/executions/${id}/finish`, { outcome: "failed", error: { code: "PROVIDER_ERROR", message: "boom", provider: "scripted" } }, bundle.executionToken);
    expect(await detail(id)).toMatchObject({ state: "failed", error: { code: "PROVIDER_ERROR", provider: "scripted" } });
  });
});

describe("cancellation (FR-016, SC-008)", () => {
  it("running execution: cancel sets cancelRequestedAt, the heartbeat reports it, and finish(cancelled) ends it", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    const { bundle } = await claimAndStartStep(h, id);
    const r = await c.post<{ state: string }>(`/executions/${id}/cancel`);
    expect(r.body.state).toBe("running");
    expect((await detail(id)).cancelRequestedAt).not.toBeNull();
    const hb = await h.internal<HeartbeatResponse>("POST", `/executions/${id}/heartbeat`, { runnerId: "runner-test" }, bundle.executionToken);
    expect(hb.body.controls.cancel).toBe(true);
    // a new step is refused once cancel is requested
    expect((await h.internal("POST", `/executions/${id}/steps`, { index: 1, modelId: "scripted-1" }, bundle.executionToken)).status).toBe(409);
    await h.internal("POST", `/executions/${id}/finish`, { outcome: "cancelled" }, bundle.executionToken);
    expect((await detail(id)).state).toBe("cancelled");
  });

  it("cancels at once when no runner holds a live lease", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    const id = await submit(c, a.id);
    await claimAndStartStep(h, id);
    await h.sql.query(`UPDATE nexus.executions SET runner_lease_expires_at = now() - interval '1 minute' WHERE id = $1`, [id]);
    expect((await c.post<{ state: string }>(`/executions/${id}/cancel`)).body.state).toBe("cancelled");
  });
});
