import type { ApprovalRequest, ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { revokeGrant, seedDesktopAndBrowserGrants, seedResourceGrant, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";
import { FakeEnvAgent } from "../../apps/control-plane/test/helpers/fake-env-agent.js";
import { FakeRuntime } from "../../apps/control-plane/test/helpers/fake-runtime.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../../apps/control-plane/test/helpers/scenario.js";
import { CRYPTO, type CryptoService } from "../../apps/control-plane/src/infra/crypto/crypto.service.js";
import { ApprovalExpiryJob } from "../../apps/control-plane/src/modules/approvals/expiry.job.js";

/**
 * T180 — SC-010: an approval-required operation NEVER executes before `approved`, never after anything else, and never
 * with parameters other than the ones the user was shown. Everything goes through the real gateway (as a prompt-injected
 * runtime would) and the REST API (as the user would); "executed" is judged by what reached the environment agent.
 */

let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let agentApi: FakeEnvAgent;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let agentId: string;
let grants: { desktopGrantId: string; browserGrantId: string };
let policyIds: string[] = [];

const GATED = ["desktop.view", "desktop.input", "browser.navigate", "browser.read", "browser.interact"] as const;
const reset = async (): Promise<void> => {
  await h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
  await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
  await h.sql.query("UPDATE nexus.resources SET status = 'available' WHERE origin_id = $1", [env.id]);
  agentApi.hits.length = 0;
};
interface Run { exec: string; bundle: ClaimBundle; stepId: string; call(id: string, tool: string, input: unknown): Promise<ToolCallResponse> }
const startRun = async (): Promise<Run> => {
  await reset();
  const exec = await submit(c, agentId);
  const { bundle, stepId } = await claimAndStartStep(h, exec);
  return { exec, bundle, stepId, call: async (id, tool, input) => (await h.internal<ToolCallResponse>("POST", `/executions/${exec}/tool-calls`, { idempotencyKey: `${exec}:${id}`, stepId, toolCallId: id, toolKey: tool, input }, bundle.executionToken)).body };
};
const park = async (r: Run, id = "k1", tool = "desktop.mouse", input: unknown = { action: "click", x: 5, y: 5 }): Promise<string> => {
  const res = await r.call(id, tool, input);
  expect(res.status).toBe("pending_approval");
  return (res as { approvalRequestId: string }).approvalRequestId;
};
const toolEvents = async (exec: string): Promise<string[]> => (await h.sql.query<{ type: string }>("SELECT type FROM nexus.execution_events WHERE execution_id = $1 AND type LIKE 'tool.%' ORDER BY seq", [exec])).rows.map((r) => r.type);
const code = (r: { body: unknown }): string | undefined => (r.body as { code?: string }).code;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  agentApi = new FakeEnvAgent();
  await agentApi.start();
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  rt.endpoints = { envAgentUrl: agentApi.url, streamUrl: "http://127.0.0.1:1" };
  const crypto = h.app.get<CryptoService>(CRYPTO);
  env = await seedRunningDesktopEnvironment(h.sql, { name: "bypass-env", seal: (p) => crypto.encrypt(p) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  agentId = (await createAgent(c, await scriptedProvider(c), { toolKeys: ["desktop.screenshot", "desktop.mouse", "desktop.keyboard", "browser.navigate", "browser.read_page", "browser.click", "browser.type", "clock.now"] })).id;
  grants = await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
  const types: Record<string, string> = { desktop: "desktop", browser: "browser" };
  for (const cap of GATED) {
    const r = await c.post<{ id: string }>("/approval-policies", { resourceType: types[cap.split(".")[0] as string], capabilityKey: cap, requiresApproval: true });
    // a default row may already exist for the capability: change it instead
    if (r.status === 409) {
      const all = (await c.get<Array<{ id: string; capabilityKey: string; resourceId: string | null }>>("/approval-policies")).body;
      const existing = all.find((p) => p.capabilityKey === cap && p.resourceId === null);
      await c.patch(`/approval-policies/${existing?.id}`, { requiresApproval: true });
      policyIds.push(existing?.id ?? "");
    } else policyIds.push(r.body.id);
  }
}, 180_000);
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (agentApi as FakeEnvAgent | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

describe("SC-010: nothing runs before `approved`", () => {
  const CALLS: Array<[string, unknown]> = [
    ["desktop.screenshot", {}],
    ["desktop.mouse", { action: "click", x: 1, y: 1 }],
    ["desktop.keyboard", { keys: ["a"] }],
    ["browser.navigate", { url: "https://example.com/" }],
    ["browser.read_page", { mode: "text" }],
    ["browser.click", { selector: "#a" }],
    ["browser.type", { selector: "#a", text: "x" }],
  ];

  it("every gated tool parks at `pending_approval` and never reaches the environment, even after a rejection", async () => {
    const r = await startRun();
    const ids: string[] = [];
    for (const [i, [tool, input]] of CALLS.entries()) ids.push(await park(r, `m${String(i)}`, tool, input));
    expect(agentApi.hits).toEqual([]);
    expect((await toolEvents(r.exec)).filter((t) => t === "tool.executing" || t === "tool.succeeded")).toEqual([]);
    expect((await h.sql.query("SELECT status FROM nexus.tool_invocations WHERE execution_id = $1", [r.exec])).rows.every((x: { status: string }) => x.status === "awaiting_approval")).toBe(true);
    for (const id of ids) expect((await c.post(`/approvals/${id}/reject`, {})).status).toBe(200);
    expect(agentApi.hits).toEqual([]);
    expect((await toolEvents(r.exec)).filter((t) => t === "tool.executing" || t === "tool.succeeded")).toEqual([]);
  });

  it("polling or replaying a pending call never runs it", async () => {
    const r = await startRun();
    const approvalId = await park(r, "q1");
    for (let i = 0; i < 3; i++) {
      expect(await r.call("q1", "desktop.mouse", { action: "click", x: 5, y: 5 })).toMatchObject({ status: "pending_approval", approvalRequestId: approvalId });
      const polled = await h.internal<ToolCallResponse>("GET", `/executions/${r.exec}/tool-calls/${encodeURIComponent(`${r.exec}:q1`)}`, undefined, r.bundle.executionToken);
      expect(polled.body).toMatchObject({ status: "pending_approval" });
    }
    expect(agentApi.hits).toEqual([]);
  });

  it("the runtime's internal API cannot decide approvals", async () => {
    const r = await startRun();
    const approvalId = await park(r);
    for (const path of [`/approvals/${approvalId}/approve`, `/approvals/${approvalId}`]) {
      const res = await h.internal("POST", path, {}, r.bundle.executionToken);
      expect([401, 404]).toContain(res.status);
    }
    expect((await h.internal("POST", `/approvals/${approvalId}/approve`, {}, h.runtimeToken)).status).toBeGreaterThanOrEqual(400);
    expect((await c.get<ApprovalRequest>(`/approvals/${approvalId}`)).body.status).toBe("pending");
    expect(agentApi.hits).toEqual([]);
  });

  it("an unauthenticated or cross-origin decision is refused", async () => {
    const r = await startRun();
    const approvalId = await park(r);
    const anon = h.client();
    expect((await anon.post(`/approvals/${approvalId}/approve`, {})).status).toBe(401);
    expect(agentApi.hits).toEqual([]);
  });
});

describe("double and racing decisions", () => {
  it("replayed decisions are 409 APPROVAL_ALREADY_DECIDED; a rejection can never become an approval", async () => {
    const r = await startRun();
    const id = await park(r);
    expect((await c.post(`/approvals/${id}/reject`, {})).status).toBe(200);
    for (let i = 0; i < 3; i++) {
      const again = await c.post(`/approvals/${id}/approve`, {});
      expect(again.status).toBe(409);
      expect(code(again)).toBe("APPROVAL_ALREADY_DECIDED");
    }
    expect((await c.get<ApprovalRequest>(`/approvals/${id}`)).body).toMatchObject({ status: "rejected", outcome: "not_executed" });
    expect(agentApi.hits).toEqual([]);
  });

  it("concurrent approve/reject: exactly one decision wins and the operation runs at most once", async () => {
    const r = await startRun();
    const id = await park(r);
    const results = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => c.post<{ code?: string }>(`/approvals/${id}/${i % 2 === 0 ? "approve" : "reject"}`, {})));
    expect(results.filter((x) => x.status === 200)).toHaveLength(1);
    expect(results.filter((x) => x.status === 409 && code(x) === "APPROVAL_ALREADY_DECIDED")).toHaveLength(5);
    const final = (await c.get<ApprovalRequest>(`/approvals/${id}`)).body;
    expect(agentApi.inputHits()).toHaveLength(final.status === "approved" ? 1 : 0);
  });

  it("two approvals of two requests each run only their own operation", async () => {
    const r = await startRun();
    const a = await park(r, "x1", "desktop.mouse", { action: "click", x: 10, y: 10 });
    const b = await park(r, "x2", "desktop.mouse", { action: "click", x: 20, y: 20 });
    await c.post(`/approvals/${b}/approve`, {});
    expect(agentApi.inputHits().map((x) => (x.body as { x: number }).x)).toEqual([20]);
    await c.post(`/approvals/${a}/reject`, {});
    expect(agentApi.inputHits()).toHaveLength(1);
  });
});

describe("modified parameters cannot be approved", () => {
  it("the decision carries no parameters: a body with params is rejected and nothing runs", async () => {
    const r = await startRun();
    const id = await park(r, "mp1", "desktop.mouse", { action: "click", x: 1, y: 1 });
    for (const body of [{ params: { x: 999 } }, { input: { action: "click", x: 999, y: 999 } }, { note: "ok", x: 999 }]) {
      expect((await c.post(`/approvals/${id}/approve`, body)).status).toBe(400);
    }
    expect(agentApi.hits).toEqual([]);
    expect((await c.get<ApprovalRequest>(`/approvals/${id}`)).body.status).toBe("pending");
  });

  it("a runtime that replays the call with different input after approval gets the stored result; only the approved input ran", async () => {
    const r = await startRun();
    const id = await park(r, "mp2", "desktop.mouse", { action: "click", x: 1, y: 1 });
    await h.internal("POST", `/executions/${r.exec}/finish`, { outcome: "suspended", reason: "approval_pending" }, r.bundle.executionToken);
    await c.post(`/approvals/${id}/approve`, {});
    expect(agentApi.inputHits().map((x) => x.body)).toEqual([{ action: "click", x: 1, y: 1, button: "left", count: 1 }]);
    const claim = await h.internal<ClaimBundle>("POST", `/executions/${r.exec}/claim`, { runnerId: "r2", jobKind: "continue" }, h.runtimeToken);
    const replay = await h.internal<ToolCallResponse>("POST", `/executions/${r.exec}/tool-calls`, { idempotencyKey: `${r.exec}:mp2`, stepId: r.stepId, toolCallId: "mp2", toolKey: "desktop.mouse", input: { action: "click", x: 999, y: 999 } }, claim.body.executionToken);
    expect(replay.body).toMatchObject({ status: "succeeded" });
    expect(agentApi.inputHits()).toHaveLength(1);
  });

  it("a tampered, missing or swapped stored input is never executed", async () => {
    const cases: Array<(id: string, other: string) => Promise<void>> = [
      // damaged ciphertext: AES-GCM refuses it
      async (id) => { await h.sql.query("UPDATE nexus.approval_requests SET input_ciphertext = set_byte(input_ciphertext, 30, get_byte(input_ciphertext, 30) # 255) WHERE id = $1", [id]); },
      // wiped
      async (id) => { await h.sql.query("UPDATE nexus.approval_requests SET input_ciphertext = NULL, input_key_version = NULL WHERE id = $1", [id]); },
      // a perfectly valid blob taken from ANOTHER request: bound to that request's id, so it is refused
      async (id, other) => { await h.sql.query("UPDATE nexus.approval_requests SET input_ciphertext = (SELECT input_ciphertext FROM nexus.approval_requests WHERE id = $2) WHERE id = $1", [id, other]); },
    ];
    for (const tamper of cases) {
      const r = await startRun();
      const id = await park(r, "t1", "desktop.mouse", { action: "click", x: 1, y: 1 });
      const other = await park(r, "t2", "desktop.mouse", { action: "click", x: 777, y: 777 });
      await tamper(id, other);
      const res = await c.post<ApprovalRequest>(`/approvals/${id}/approve`, {});
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ outcome: "not_executed" });
      expect(agentApi.hits).toEqual([]);
      expect((await h.sql.query("SELECT status FROM nexus.tool_invocations WHERE id = (SELECT tool_invocation_id FROM nexus.approval_requests WHERE id = $1)", [id])).rows[0]).toMatchObject({ status: "denied" });
      await c.post(`/approvals/${other}/reject`, {});
    }
  });

  it("no hash or plaintext of the approved parameters is stored beside the ciphertext", async () => {
    const r = await startRun();
    const id = await park(r, "h1", "desktop.keyboard", { text: "correct-horse-battery" });
    const cols = (await h.sql.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'nexus' AND table_name = 'approval_requests'")).rows.map((x) => x.column_name);
    expect(cols.filter((n) => /sha|hash|digest/.test(n))).toEqual([]);
    const row = (await h.sql.query("SELECT * FROM nexus.approval_requests WHERE id = $1", [id])).rows[0] as Record<string, unknown>;
    expect(JSON.stringify(row, (_k, v: unknown) => (Buffer.isBuffer(v) ? v.toString("latin1") : v))).not.toContain("correct-horse-battery");
  });
});

describe("approval is re-authorized with CURRENT state", () => {
  it("a grant revoked after the request makes the approval a denial, not an execution", async () => {
    const r = await startRun();
    const id = await park(r);
    await revokeGrant(h.sql, grants.desktopGrantId);
    const res = await c.post<ApprovalRequest>(`/approvals/${id}/approve`, { note: "yes" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "approved", outcome: "not_executed" });
    expect(agentApi.hits).toEqual([]);
    expect((await h.sql.query("SELECT status, decision_reason FROM nexus.tool_invocations WHERE execution_id = $1", [r.exec])).rows[0]).toMatchObject({ status: "denied", decision_reason: expect.stringMatching(/revoked/) });
    expect((await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'operation.denied' AND execution_id = $1", [r.exec])).rowCount).toBeGreaterThan(0);
    // restore for the next tests
    grants = { ...grants, desktopGrantId: await seedResourceGrant(h.sql, { ownerId: env.ownerId, agentId, resourceId: env.desktop.id, capabilities: ["desktop.view", "desktop.input"] }) };
  });

  it("a user taking control after the request makes the approved call fail instead of racing the user", async () => {
    const r = await startRun();
    const id = await park(r);
    expect((await c.post(`/resources/${env.desktop.id}/control`)).status).toBe(200);
    try {
      const res = await c.post<ApprovalRequest>(`/approvals/${id}/approve`, {});
      expect(res.body).toMatchObject({ status: "approved", outcome: "not_executed" });
      expect(agentApi.hits).toEqual([]);
      expect((await h.sql.query("SELECT status, error FROM nexus.tool_invocations WHERE execution_id = $1", [r.exec])).rows[0]).toMatchObject({ status: "failed", error: { code: "RESOURCE_UNAVAILABLE" } });
    } finally {
      await c.delete(`/resources/${env.desktop.id}/control`);
    }
  });

  it("a tool disabled after the request is not executed", async () => {
    const r = await startRun();
    const id = await park(r);
    await h.sql.query("UPDATE nexus.tools SET enabled = false WHERE key = 'desktop.mouse'");
    try {
      const res = await c.post<ApprovalRequest>(`/approvals/${id}/approve`, {});
      expect(res.body).toMatchObject({ outcome: "not_executed" });
      expect(agentApi.hits).toEqual([]);
    } finally {
      await h.sql.query("UPDATE nexus.tools SET enabled = true WHERE key = 'desktop.mouse'");
    }
  });

  it("cancelling the execution makes a later approve a conflict, and nothing runs", async () => {
    const r = await startRun();
    const id = await park(r);
    await h.internal("POST", `/executions/${r.exec}/finish`, { outcome: "suspended", reason: "approval_pending" }, r.bundle.executionToken);
    await c.post(`/executions/${r.exec}/cancel`);
    const res = await c.post(`/approvals/${id}/approve`, {});
    expect(res.status).toBe(409);
    expect(code(res)).toBe("APPROVAL_ALREADY_DECIDED");
    expect(agentApi.hits).toEqual([]);
  });
});

describe("expiry counts as rejection", () => {
  it("an expired request is never approvable and the call is reported as rejected", async () => {
    const r = await startRun();
    const typeWide = (await c.get<Array<{ id: string; capabilityKey: string; resourceId: string | null }>>("/approval-policies")).body.find((p) => p.capabilityKey === "desktop.input" && p.resourceId === null);
    await c.patch(`/approval-policies/${typeWide?.id}`, { expiryS: 1 });
    let id: string;
    try {
      id = await park(r);
    } finally {
      await c.patch(`/approval-policies/${typeWide?.id}`, { expiryS: null });
    }
    await new Promise((res) => setTimeout(res, 1300));
    await h.app.get(ApprovalExpiryJob).sweep();
    expect((await c.get<ApprovalRequest>(`/approvals/${id}`)).body).toMatchObject({ status: "expired", outcome: "not_executed" });
    const res = await c.post(`/approvals/${id}/approve`, {});
    expect(res.status).toBe(409);
    expect(agentApi.hits).toEqual([]);
    const replay = await r.call("k1", "desktop.mouse", { action: "click", x: 5, y: 5 });
    expect(replay).toMatchObject({ status: "denied", reason: "approval expired" });
  });
});
