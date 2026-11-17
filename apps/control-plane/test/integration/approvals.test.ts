import type { ApprovalRequest, ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { TestWsClient, seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import type { Queue } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import { EXECUTIONS_QUEUE } from "../../src/infra/queue/queue.module.js";
import { ApprovalExpiryJob } from "../../src/modules/approvals/expiry.job.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeEnvAgent } from "../helpers/fake-env-agent.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { PASSPHRASE, claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/** T181 — the approval flow end to end, through the real gateway, REST API, queue and database. */

let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let envAgent: FakeEnvAgent;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let agentId: string;
let policyId: string;

const SECRET = "hunter2-very-secret";

const reset = async (): Promise<void> => {
  await h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
  await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
  await h.sql.query("UPDATE nexus.resources SET status = 'available' WHERE origin_id = $1", [env.id]);
  envAgent.hits.length = 0;
  envAgent.failInput = false;
};

interface Run {
  readonly exec: string;
  readonly bundle: ClaimBundle;
  readonly stepId: string;
  call(toolCallId: string, tool: string, input: unknown): Promise<ToolCallResponse>;
}
const startRun = async (): Promise<Run> => {
  await reset();
  const exec = await submit(c, agentId);
  const { bundle, stepId } = await claimAndStartStep(h, exec);
  return {
    exec, bundle, stepId,
    call: async (toolCallId, tool, input) => (await h.internal<ToolCallResponse>("POST", `/executions/${exec}/tool-calls`, { idempotencyKey: `${exec}:${toolCallId}`, stepId, toolCallId, toolKey: tool, input }, bundle.executionToken)).body,
  };
};
const suspend = async (r: Run): Promise<void> => {
  expect((await h.internal("POST", `/executions/${r.exec}/finish`, { outcome: "suspended", reason: "approval_pending" }, r.bundle.executionToken)).status).toBeLessThan(300);
};
const exec = async (id: string): Promise<{ state: string; activity: string; pendingApprovals: string[]; runner_id: string | null }> => {
  const d = (await c.get<{ state: string; activity: string; pendingApprovals: string[] }>(`/executions/${id}`)).body;
  const runner = (await h.sql.query<{ runner_id: string | null }>("SELECT runner_id FROM nexus.executions WHERE id = $1", [id])).rows[0]?.runner_id ?? null;
  return { ...d, runner_id: runner };
};
const eventTypes = async (id: string): Promise<string[]> => (await h.sql.query<{ type: string }>("SELECT type FROM nexus.execution_events WHERE execution_id = $1 ORDER BY seq", [id])).rows.map((r) => r.type);
const invocation = async (id: string): Promise<{ status: string; decision_reason: string | null }> =>
  (await h.sql.query<{ status: string; decision_reason: string | null }>("SELECT status, decision_reason FROM nexus.tool_invocations WHERE execution_id = $1 ORDER BY requested_at DESC LIMIT 1", [id])).rows[0] ?? { status: "?", decision_reason: null };
const queue = (): Queue => h.app.get(EXECUTIONS_QUEUE);
const continueJobs = async (id: string): Promise<number> =>
  (await queue().getJobs(["waiting", "delayed", "active", "completed", "prioritized"])).filter((j) => j.name === "continue" && (j.data as { executionId?: string }).executionId === id).length;
const waitFor = async (what: string, fn: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 60; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const claimContinue = (id: string) => h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "runner-2", jobKind: "continue" }, h.runtimeToken);

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  envAgent = new FakeEnvAgent();
  await envAgent.start();
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  rt.endpoints = { envAgentUrl: envAgent.url, streamUrl: "http://127.0.0.1:1" };
  const crypto = h.app.get<CryptoService>(CRYPTO);
  env = await seedRunningDesktopEnvironment(h.sql, { name: "approval-env", seal: (p) => crypto.encrypt(p) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  agentId = (await createAgent(c, await scriptedProvider(c), { toolKeys: ["desktop.mouse", "desktop.keyboard", "clock.now"] })).id;
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
  // desktop input is allowed by default; this type-wide policy makes it ask first
  const created = await c.post<{ id: string }>("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true });
  expect(created.status).toBe(201);
  policyId = created.body.id;
}, 180_000);
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (envAgent as FakeEnvAgent | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

describe("approval request creation (T188)", () => {
  it("parks an approval-required call: nothing executes, the execution waits, params are masked", async () => {
    const r = await startRun();
    const res = await r.call("k1", "desktop.keyboard", { text: SECRET });
    expect(res).toMatchObject({ status: "pending_approval" });
    const approvalId = (res as { approvalRequestId: string }).approvalRequestId;

    // SC-010: the operation did not run, and the execution says why it is quiet
    expect(envAgent.inputHits()).toHaveLength(0);
    expect(await invocation(r.exec)).toMatchObject({ status: "awaiting_approval" });
    expect(await exec(r.exec)).toMatchObject({ state: "waiting_for_approval", activity: "waiting_for_approval", pendingApprovals: [approvalId] });
    const types = await eventTypes(r.exec);
    expect(types).toContain("approval.requested");
    expect((await h.sql.query("SELECT 1 FROM nexus.execution_events WHERE execution_id = $1 AND type = 'execution.state_changed' AND payload->>'to' = 'waiting_for_approval'", [r.exec])).rowCount).toBe(1);

    // the pending list shows who, what and where, with the secret masked everywhere it is stored or shown
    const list = (await c.get<ApprovalRequest[]>("/approvals?status=pending")).body;
    const mine = list.find((a) => a.id === approvalId);
    expect(mine).toMatchObject({ status: "pending", operation: "desktop.keyboard", capabilityKey: "desktop.input", executionId: r.exec, expiresAt: null, outcome: null });
    expect(mine?.resource).toMatchObject({ id: env.desktop.id, type: "desktop" });
    expect(mine?.agent.id).toBe(agentId);
    const persisted = JSON.stringify((await h.sql.query("SELECT params_masked, encode(input_ciphertext, 'escape') AS ct FROM nexus.approval_requests WHERE id = $1", [approvalId])).rows);
    expect(persisted).not.toContain(SECRET);
    const wire = JSON.stringify([list, (await c.get(`/approvals/${approvalId}`)).body, (await h.sql.query("SELECT payload FROM nexus.execution_events WHERE execution_id = $1", [r.exec])).rows, (await h.sql.query("SELECT params FROM nexus.tool_invocations WHERE execution_id = $1", [r.exec])).rows]);
    expect(wire).not.toContain(SECRET);

    // idempotent: asking again returns the same request, never a second one
    expect(await r.call("k1", "desktop.keyboard", { text: SECRET })).toMatchObject({ status: "pending_approval", approvalRequestId: approvalId });
    expect((await h.sql.query("SELECT 1 FROM nexus.approval_requests WHERE execution_id = $1", [r.exec])).rowCount).toBe(1);
  });

  it("an operation whose policy says no approval is still allowed straight away", async () => {
    const r = await startRun();
    await c.patch(`/approval-policies/${policyId}`, { requiresApproval: false });
    try {
      expect(await r.call("n1", "desktop.mouse", { action: "click", x: 1, y: 2 })).toMatchObject({ status: "succeeded" });
      expect(envAgent.inputHits()).toHaveLength(1);
    } finally {
      await c.patch(`/approval-policies/${policyId}`, { requiresApproval: true });
    }
  });

  it("parallel calls of one step each get their own request; the execution resumes only after all are decided", async () => {
    const r = await startRun();
    const [a, b] = await Promise.all([r.call("p1", "desktop.mouse", { action: "click", x: 1, y: 1 }), r.call("p2", "desktop.mouse", { action: "click", x: 2, y: 2 })]);
    expect(a).toMatchObject({ status: "pending_approval" });
    expect(b).toMatchObject({ status: "pending_approval" });
    await suspend(r);
    const ids = [a, b].map((x) => (x as { approvalRequestId: string }).approvalRequestId);
    expect((await exec(r.exec)).pendingApprovals.sort()).toEqual([...ids].sort());

    expect((await c.post(`/approvals/${ids[0] ?? ""}/approve`, {})).status).toBe(200);
    expect((await exec(r.exec)).state).toBe("waiting_for_approval"); // one is still open
    expect(await continueJobs(r.exec)).toBe(0);
    expect((await c.post(`/approvals/${ids[1] ?? ""}/reject`, { note: "no" })).status).toBe(200);
    expect((await exec(r.exec)).state).toBe("running");
    await waitFor("continue job", async () => (await continueJobs(r.exec)) === 1);
    expect(envAgent.inputHits()).toHaveLength(1); // only the approved click ran
  });
});

describe("decisions (T187, T189)", () => {
  it("approve: runs the stored parameters once, records the outcome, resumes the execution with a continue job", async () => {
    const r = await startRun();
    const res = (await r.call("a1", "desktop.keyboard", { text: SECRET })) as { approvalRequestId: string };
    await suspend(r);
    expect(await exec(r.exec)).toMatchObject({ state: "waiting_for_approval", runner_id: null });

    const approved = await c.post<ApprovalRequest>(`/approvals/${res.approvalRequestId}/approve`, { note: "looks right" });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: "approved", decisionNote: "looks right", outcome: "executed_succeeded" });
    expect(approved.body.decidedAt).not.toBeNull();

    // what ran is what was requested: the real text, never the mask, exactly once
    expect(envAgent.inputHits().map((x) => x.body)).toEqual([{ action: "type", text: SECRET }]);
    expect(await invocation(r.exec)).toMatchObject({ status: "succeeded" });
    expect((await h.sql.query("SELECT input_ciphertext FROM nexus.approval_requests WHERE id = $1", [res.approvalRequestId])).rows[0]).toMatchObject({ input_ciphertext: null });
    expect(await exec(r.exec)).toMatchObject({ state: "running", pendingApprovals: [] });
    await waitFor("continue job", async () => (await continueJobs(r.exec)) === 1);
    const types = await eventTypes(r.exec);
    expect(types).toEqual(expect.arrayContaining(["approval.requested", "approval.decided", "tool.authorized", "tool.executing", "tool.succeeded"]));
    expect((await h.sql.query("SELECT details FROM nexus.audit_records WHERE action = 'approval.decided' AND target_id = $1", [res.approvalRequestId])).rows[0]).toBeDefined();

    // the continue claim hands the next runner a running execution; replaying the call returns the stored result
    const claim = await claimContinue(r.exec);
    expect(claim.status).toBe(200);
    expect(claim.body.execution.lastStepId).toBe(r.stepId);
    expect(claim.body.execution.nextStepIndex).toBe(1);
    const replay = await h.internal<ToolCallResponse>("POST", `/executions/${r.exec}/tool-calls`, { idempotencyKey: `${r.exec}:a1`, stepId: r.stepId, toolCallId: "a1", toolKey: "desktop.keyboard", input: { text: SECRET } }, claim.body.executionToken);
    expect(replay.body).toMatchObject({ status: "succeeded" });
    expect(envAgent.inputHits()).toHaveLength(1);
  });

  it("an approved operation that fails is recorded as executed_failed, and still resumes the execution", async () => {
    const r = await startRun();
    envAgent.failInput = true;
    const res = (await r.call("f1", "desktop.mouse", { action: "click", x: 3, y: 3 })) as { approvalRequestId: string };
    await suspend(r);
    const approved = await c.post<ApprovalRequest>(`/approvals/${res.approvalRequestId}/approve`, {});
    expect(approved.body).toMatchObject({ status: "approved", outcome: "executed_failed" });
    expect(await invocation(r.exec)).toMatchObject({ status: "failed" });
    expect((await exec(r.exec)).state).toBe("running");
  });

  it("reject: nothing runs, the agent is told `rejected by user`, and the execution resumes", async () => {
    const r = await startRun();
    const res = (await r.call("r1", "desktop.mouse", { action: "click", x: 9, y: 9 })) as { approvalRequestId: string };
    await suspend(r);
    const rejected = await c.post<ApprovalRequest>(`/approvals/${res.approvalRequestId}/reject`, { note: "not now" });
    expect(rejected.body).toMatchObject({ status: "rejected", decisionNote: "not now", outcome: "not_executed" });
    expect(envAgent.inputHits()).toHaveLength(0);
    expect(await invocation(r.exec)).toMatchObject({ status: "rejected", decision_reason: "rejected by user" });
    expect((await exec(r.exec)).state).toBe("running");
    await waitFor("continue job", async () => (await continueJobs(r.exec)) === 1);

    const claim = await claimContinue(r.exec);
    const replay = await h.internal<ToolCallResponse>("POST", `/executions/${r.exec}/tool-calls`, { idempotencyKey: `${r.exec}:r1`, stepId: r.stepId, toolCallId: "r1", toolKey: "desktop.mouse", input: { action: "click", x: 9, y: 9 } }, claim.body.executionToken);
    expect(replay.body).toEqual({ status: "denied", invocationId: expect.any(String) as string, reason: "rejected by user" });
    expect(envAgent.inputHits()).toHaveLength(0);
  });

  it("a second decision is 409 APPROVAL_ALREADY_DECIDED and changes nothing", async () => {
    const r = await startRun();
    const res = (await r.call("d1", "desktop.mouse", { action: "click", x: 4, y: 4 })) as { approvalRequestId: string };
    await suspend(r);
    expect((await c.post(`/approvals/${res.approvalRequestId}/approve`, {})).status).toBe(200);
    for (const verb of ["approve", "reject"]) {
      const again = await c.post<{ code: string }>(`/approvals/${res.approvalRequestId}/${verb}`, {});
      expect(again.status).toBe(409);
      expect(again.body.code).toBe("APPROVAL_ALREADY_DECIDED");
    }
    expect(envAgent.inputHits()).toHaveLength(1);
    expect((await c.get<ApprovalRequest>(`/approvals/${res.approvalRequestId}`)).body.status).toBe("approved");
  });

  it("decision bodies cannot carry parameters, and unknown ids are 404", async () => {
    expect((await c.post("/approvals/00000000-0000-4000-8000-000000000000/approve", {})).status).toBe(404);
    const r = await startRun();
    const res = (await r.call("b1", "desktop.mouse", { action: "click", x: 5, y: 5 })) as { approvalRequestId: string };
    expect((await c.post(`/approvals/${res.approvalRequestId}/approve`, { note: "x", params: { x: 999 } })).status).toBe(400);
    expect((await c.get<ApprovalRequest>(`/approvals/${res.approvalRequestId}`)).body.status).toBe("pending");
  });
});

describe("expiry (T190)", () => {
  it("an unanswered request past its expiry is a rejection, never an approval", async () => {
    const r = await startRun();
    expect((await c.patch(`/approval-policies/${policyId}`, { expiryS: 1 })).status).toBe(200);
    let approvalId: string;
    try {
      approvalId = ((await r.call("e1", "desktop.mouse", { action: "click", x: 6, y: 6 })) as { approvalRequestId: string }).approvalRequestId;
    } finally {
      await c.patch(`/approval-policies/${policyId}`, { expiryS: null });
    }
    await suspend(r);
    const pending = (await c.get<ApprovalRequest>(`/approvals/${approvalId}`)).body;
    expect(pending.expiresAt).not.toBeNull();

    await new Promise((res) => setTimeout(res, 1300));
    await h.app.get(ApprovalExpiryJob).sweep();
    const expired = (await c.get<ApprovalRequest>(`/approvals/${approvalId}`)).body;
    expect(expired).toMatchObject({ status: "expired", outcome: "not_executed" });
    expect(envAgent.inputHits()).toHaveLength(0);
    expect(await invocation(r.exec)).toMatchObject({ status: "rejected", decision_reason: "approval expired" });
    expect((await exec(r.exec)).state).toBe("running");
    const again = await c.post<{ code: string }>(`/approvals/${approvalId}/approve`, {});
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("APPROVAL_ALREADY_DECIDED");
    expect(envAgent.inputHits()).toHaveLength(0);
  });

  it("approving after the deadline settles it as expired instead of running it", async () => {
    const r = await startRun();
    await c.patch(`/approval-policies/${policyId}`, { expiryS: 1 });
    const res = (await r.call("e2", "desktop.mouse", { action: "click", x: 7, y: 7 })) as { approvalRequestId: string };
    await c.patch(`/approval-policies/${policyId}`, { expiryS: null });
    await suspend(r);
    await new Promise((x) => setTimeout(x, 1300));
    const late = await c.post<{ code: string }>(`/approvals/${res.approvalRequestId}/approve`, {});
    expect(late.status).toBe(409);
    expect((await c.get<ApprovalRequest>(`/approvals/${res.approvalRequestId}`)).body.status).toBe("expired");
    expect(envAgent.inputHits()).toHaveLength(0);
  });

  it("the user-level approval_expiry_s setting applies when the policy sets none", async () => {
    await c.patch("/settings", { approval_expiry_s: 3600 });
    try {
      const r = await startRun();
      const res = (await r.call("e3", "desktop.mouse", { action: "click", x: 8, y: 8 })) as { approvalRequestId: string };
      const a = (await c.get<ApprovalRequest>(`/approvals/${res.approvalRequestId}`)).body;
      expect(Date.parse(a.expiresAt ?? "") - Date.parse(a.requestedAt)).toBe(3_600_000);
    } finally {
      await c.patch("/settings", { approval_expiry_s: null });
    }
  });

  it("cancelling the execution cancels its pending requests", async () => {
    const r = await startRun();
    const res = (await r.call("c1", "desktop.mouse", { action: "click", x: 1, y: 9 })) as { approvalRequestId: string };
    await suspend(r);
    expect((await c.post(`/executions/${r.exec}/cancel`)).status).toBe(202);
    const a = (await c.get<ApprovalRequest>(`/approvals/${res.approvalRequestId}`)).body;
    expect(a).toMatchObject({ status: "cancelled", outcome: "not_executed" });
    expect(envAgent.inputHits()).toHaveLength(0);
    expect(await invocation(r.exec)).toMatchObject({ status: "cancelled" });
  });
});

describe("approval policies (T187)", () => {
  it("seeds the catalog defaults, validates targets, and resets a default instead of deleting it", async () => {
    const list = (await c.get<Array<{ id: string; capabilityKey: string; resourceType: string | null; isDefault: boolean; requiresApproval: boolean }>>("/approval-policies")).body;
    const dl = list.find((p) => p.capabilityKey === "fs.delete" && p.isDefault);
    expect(dl).toMatchObject({ resourceType: "filesystem", requiresApproval: true });
    expect(list.find((p) => p.capabilityKey === "host_terminal.exec" && p.isDefault)).toBeDefined();

    expect((await c.patch(`/approval-policies/${dl?.id ?? ""}`, { requiresApproval: false, expiryS: 600 })).body).toMatchObject({ requiresApproval: false, expiryS: 600, isDefault: true });
    expect((await c.delete(`/approval-policies/${dl?.id ?? ""}`)).status).toBe(204);
    expect((await c.get<Array<{ id: string; requiresApproval: boolean; expiryS: number | null }>>("/approval-policies")).body.find((p) => p.id === dl?.id)).toMatchObject({ requiresApproval: true, expiryS: null });

    expect((await c.post("/approval-policies", { capabilityKey: "desktop.input", requiresApproval: true })).status).toBe(400); // no target
    expect((await c.post("/approval-policies", { resourceType: "browser", resourceId: env.desktop.id, capabilityKey: "desktop.input", requiresApproval: true })).status).toBe(400); // both targets
    expect((await c.post("/approval-policies", { resourceType: "browser", capabilityKey: "desktop.input", requiresApproval: true })).status).toBe(400); // wrong type
    expect((await c.post("/approval-policies", { resourceType: "desktop", capabilityKey: "nope.nothing", requiresApproval: true })).status).toBe(400);
    expect((await c.post("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: false })).status).toBe(409); // already exists

    const specific = await c.post<{ id: string; resourceId: string }>("/approval-policies", { resourceId: env.desktop.id, capabilityKey: "desktop.view", requiresApproval: true, expiryS: 120 });
    expect(specific.status).toBe(201);
    expect(specific.body.resourceId).toBe(env.desktop.id);
    expect((await c.delete(`/approval-policies/${specific.body.id}`)).status).toBe(204);
    expect((await c.get<Array<{ id: string }>>("/approval-policies")).body.find((p) => p.id === specific.body.id)).toBeUndefined();
  });

  it("a resource-specific policy overrides the type-wide one for that resource only", async () => {
    const specific = await c.post<{ id: string }>("/approval-policies", { resourceId: env.desktop.id, capabilityKey: "desktop.input", requiresApproval: false });
    expect(specific.status).toBe(201);
    try {
      const r = await startRun();
      expect(await r.call("o1", "desktop.mouse", { action: "click", x: 2, y: 2 })).toMatchObject({ status: "succeeded" });
    } finally {
      await c.delete(`/approval-policies/${specific.body.id}`);
    }
  });
});

describe("approvals topic (T193)", () => {
  it("sends a snapshot of what is pending, then created and decided deltas within the 2 s target", async () => {
    const r = await startRun();
    const firstId = ((await r.call("w0", "desktop.mouse", { action: "click", x: 30, y: 30 })) as { approvalRequestId: string }).approvalRequestId;

    expect(c.sessionCookie).toBeTruthy();
    const ws = new TestWsClient(`ws://127.0.0.1:${String(h.config.port)}/api/ws`, { cookie: c.sessionCookie ?? "", origin: h.origin });
    await ws.opened;
    try {
      ws.send({ op: "subscribe", id: "a1", topic: "approvals" });
      const sub = (await ws.waitFor((f) => f["op"] === "subscribed" && f["topic"] === "approvals")) as { snapshot: { items: ApprovalRequest[] } };
      expect(sub.snapshot.items.map((a) => a.id)).toContain(firstId);

      const started = Date.now();
      const second = ((await r.call("w1", "desktop.mouse", { action: "click", x: 31, y: 31 })) as { approvalRequestId: string }).approvalRequestId;
      const created = (await ws.waitFor((f) => f["op"] === "event" && f["topic"] === "approvals" && (f["event"] as { type?: string }).type === "approval.created" && (f["event"] as { approval: { id: string } }).approval.id === second)) as { event: { approval: ApprovalRequest } };
      expect(Date.now() - started).toBeLessThan(2000);
      expect(created.event.approval).toMatchObject({ status: "pending", operation: "desktop.mouse", agent: { id: agentId } });

      await suspend(r);
      await c.post(`/approvals/${second}/reject`, { note: "no" });
      const decided = (await ws.waitFor((f) => f["op"] === "event" && (f["event"] as { type?: string }).type === "approval.decided" && (f["event"] as { approval: { id: string } }).approval.id === second)) as { event: { approval: ApprovalRequest } };
      expect(decided.event.approval).toMatchObject({ status: "rejected", decisionNote: "no" });

      // a request cancelled because its execution ended is announced too
      await c.post(`/executions/${r.exec}/cancel`);
      const cancelled = (await ws.waitFor((f) => f["op"] === "event" && (f["event"] as { type?: string; approval?: { id: string; status: string } }).approval?.id === firstId && (f["event"] as { approval: { status: string } }).approval.status === "cancelled")) as { event: { type: string } };
      expect(cancelled.event.type).toBe("approval.decided");
    } finally {
      ws.close();
    }
  });
});

describe("restart persistence (US4-AS4)", () => {
  it("a pending request survives a full restart of the control plane and is still not executed", async () => {
    const r = await startRun();
    const res = (await r.call("s1", "desktop.mouse", { action: "click", x: 11, y: 11 })) as { approvalRequestId: string };
    await suspend(r);
    await h.restart();

    c = h.client();
    expect((await c.post("/auth/login", { passphrase: PASSPHRASE })).status).toBeLessThan(300);
    expect((await c.get<ApprovalRequest[]>("/approvals?status=pending")).body.map((a) => a.id)).toContain(res.approvalRequestId);
    expect(envAgent.inputHits()).toHaveLength(0);
    expect((await exec(r.exec)).state).toBe("waiting_for_approval");
    expect((await c.post<ApprovalRequest>(`/approvals/${res.approvalRequestId}/approve`, {})).body).toMatchObject({ status: "approved", outcome: "executed_succeeded" });
    expect(envAgent.inputHits()).toHaveLength(1);
    expect((await exec(r.exec)).state).toBe("running");
  });
});
