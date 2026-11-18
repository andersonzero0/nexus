import { DashboardSchema, type Dashboard } from "@nexus/contracts";
import { TestWsClient, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/** T225 / FR-060: the dashboard aggregates are accurate on a fresh install and with data, and metric changes are pushed. */
let h: Harness;
let c: TestApiClient;
const get = async (): Promise<Dashboard> => {
  const r = await c.get<Dashboard>("/dashboard");
  expect(r.status).toBe(200);
  return DashboardSchema.parse(r.body);
};

/** claim → step → finish: a run that ends the given way. */
async function finishRun(agentId: string, outcome: "completed" | "failed"): Promise<string> {
  const id = await submit(c, agentId, `dash ${outcome}`);
  const { bundle } = await claimAndStartStep(h, id);
  const body = outcome === "completed" ? { outcome, result: "ok" } : { outcome, error: { code: "PROVIDER_ERROR", message: "the model call failed" } };
  expect((await h.internal("POST", `/executions/${id}/finish`, body, bundle.executionToken)).status).toBeLessThan(300);
  return id;
}

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
}, 180_000);
afterAll(async () => {
  await h.stop();
});

describe("fresh install", () => {
  it("returns zeros, empty lists and a null success rate (nothing to divide)", async () => {
    const d = await get();
    expect(d.agents).toEqual({ total: 0, enabled: 0, disabled: 0, misconfigured: 0 });
    expect(d.executions).toEqual({ active: [], recent: [], last24h: 0, successRate24h: null });
    expect(d.environments).toEqual({ running: 0, total: 0, items: [] });
    expect(d.resources.total).toBe(0);
    expect(d.pendingApprovals).toEqual([]);
    expect(d.recentEvents).toEqual([]);
    expect(d.metrics).toEqual({ executions24h: 0, successRate24h: null, activeExecutions: 0, runningEnvironments: 0, pendingApprovals: 0 });
  });

  it("requires a session", async () => {
    expect((await h.client().get("/dashboard")).status).toBe(401);
  });
});

describe("with data", () => {
  let agentA: string;
  let completed: string;
  let failed: string;
  let running: string;
  let old: string;

  beforeAll(async () => {
    const provider = await scriptedProvider(c);
    agentA = (await createAgent(c, provider, { name: "dash-a" })).id;
    const disabled = (await createAgent(c, provider, { name: "dash-b" })).id;
    expect((await c.post(`/agents/${disabled}/disable`, { runningExecutions: "let_finish" })).status).toBe(200);
    expect((await c.post("/agents", { name: "dash-c", instructions: "x" })).status).toBe(201); // no provider: misconfigured

    completed = await finishRun(agentA, "completed");
    failed = await finishRun(agentA, "failed");
    const cancelled = await submit(c, agentA, "dash cancelled");
    expect((await c.post(`/executions/${cancelled}/cancel`)).status).toBe(202);
    old = await finishRun(agentA, "completed");
    await h.sql.query("UPDATE nexus.executions SET created_at = now() - interval '3 days', started_at = now() - interval '3 days', ended_at = now() - interval '3 days' WHERE id = $1", [old]);
    running = await submit(c, agentA, "dash running");
    await claimAndStartStep(h, running, "runner-dash");

    const crypto = h.app.get<CryptoService>(CRYPTO);
    await seedRunningDesktopEnvironment(h.sql, { name: "dash-env", containerId: "d".repeat(64), networkId: "e".repeat(64), seal: (p) => crypto.encrypt(p) });
    await h.sql.query("UPDATE nexus.resources SET status = 'unavailable' WHERE id = (SELECT id FROM nexus.resources ORDER BY id LIMIT 1)");
  });

  it("counts agents by status (deleted ones do not count)", async () => {
    expect((await get()).agents).toEqual({ total: 3, enabled: 1, disabled: 1, misconfigured: 1 });
  });

  it("splits executions into active and recent and counts only the last 24 hours", async () => {
    const d = await get();
    expect(d.executions.active.map((e) => e.id)).toEqual([running]);
    expect(d.executions.recent.map((e) => e.id)).toContain(completed);
    expect(d.executions.recent.map((e) => e.id)).toContain(old);
    expect(d.executions.recent.every((e) => ["completed", "failed", "cancelled", "interrupted"].includes(e.state))).toBe(true);
    const times = d.executions.recent.map((e) => Date.parse(e.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    // completed, failed, cancelled, running are recent; `old` is three days old
    expect(d.executions.last24h).toBe(4);
    expect(d.metrics.executions24h).toBe(4);
    expect(d.metrics.activeExecutions).toBe(1);
  });

  it("success rate = completed / (completed + failed + interrupted) over runs that ended in 24 h; cancelled and old runs do not count", async () => {
    const d = await get();
    expect(d.executions.successRate24h).toBe(0.5);
    expect(d.metrics.successRate24h).toBe(0.5);
    await h.sql.query("UPDATE nexus.executions SET state = 'interrupted' WHERE id = $1", [failed]);
    expect((await get()).executions.successRate24h).toBe(0.5);
    await h.sql.query("UPDATE nexus.executions SET state = 'failed' WHERE id = $1", [failed]);
  });

  it("lists environments and resources by status", async () => {
    const d = await get();
    expect(d.environments.total).toBe(1);
    expect(d.environments.running).toBe(1);
    expect(d.environments.items[0]).toMatchObject({ name: "dash-env", status: "running" });
    expect(d.metrics.runningEnvironments).toBe(1);
    expect(d.resources.total).toBeGreaterThanOrEqual(2);
    expect(d.resources.byStatus["unavailable"]).toBe(1);
    expect(d.resources.byStatus["available"]).toBe(d.resources.total - 1);
  });

  it("highlights pending approvals and drops decided ones", async () => {
    const step = (await h.sql.query<{ id: string }>("SELECT id FROM nexus.execution_steps WHERE execution_id = $1 LIMIT 1", [running])).rows[0]?.id ?? "";
    const inv = (
      await h.sql.query<{ id: string }>(
        `INSERT INTO nexus.tool_invocations (id, execution_id, step_id, tool_call_id, idempotency_key, tool_key, params, status) VALUES (gen_random_uuid(), $1, $2, 'ap', $3, 'clock.now', '{}'::jsonb, 'awaiting_approval') RETURNING id`,
        [running, step, `${running}:ap`],
      )
    ).rows[0]?.id ?? "";
    const approval = (
      await h.sql.query<{ id: string }>(
        `INSERT INTO nexus.approval_requests (id, owner_id, execution_id, agent_id, tool_invocation_id, capability_key, operation, params_masked, status)
         SELECT gen_random_uuid(), owner_id, id, agent_id, $2, 'clock.read', 'clock.now', '{}'::jsonb, 'pending' FROM nexus.executions WHERE id = $1 RETURNING id`,
        [running, inv],
      )
    ).rows[0]?.id ?? "";
    const d = await get();
    expect(d.pendingApprovals.map((a) => a.id)).toEqual([approval]);
    expect(d.pendingApprovals[0]).toMatchObject({ operation: "clock.now", agent: { name: "dash-a" } });
    expect(d.metrics.pendingApprovals).toBe(1);

    await h.sql.query("UPDATE nexus.approval_requests SET status = 'rejected', decided_at = now() WHERE id = $1", [approval]);
    expect((await get()).pendingApprovals).toEqual([]);
  });

  it("recent events are the notable ones, newest first, with the agent and a readable summary", async () => {
    const d = await get();
    const kinds = new Set(d.recentEvents.map((e) => e.type));
    expect(kinds.has("execution.error")).toBe(true);
    expect(kinds.has("step.started")).toBe(false);
    expect(kinds.has("model.call_started")).toBe(false);
    const err = d.recentEvents.find((e) => e.type === "execution.error" && e.executionId === failed);
    expect(err).toMatchObject({ agent: { name: "dash-a" } });
    expect(err?.summary).toContain("PROVIDER_ERROR");
    const times = d.recentEvents.map((e) => Date.parse(e.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(d.recentEvents.length).toBeLessThanOrEqual(10);
  });
});

describe("live metrics on the dashboard topic", () => {
  it("sends a snapshot on subscribe and a dashboard.metrics delta when an execution starts", async () => {
    const before = (await get()).metrics;
    const ws = new TestWsClient(`ws://127.0.0.1:${String(h.config.port)}/api/ws`, { cookie: c.sessionCookie ?? "", origin: h.origin });
    await ws.opened;
    ws.send({ op: "subscribe", id: "d1", topic: "dashboard" });
    const sub = await ws.waitFor((f) => f["op"] === "subscribed");
    expect((sub["snapshot"] as { metrics: Dashboard["metrics"] }).metrics.activeExecutions).toBe(before.activeExecutions);

    const agent = (await c.get<Array<{ id: string; name: string }>>("/agents")).body.find((a) => a.name === "dash-a")?.id ?? "";
    await submit(c, agent, "dash push");
    const delta = await ws.waitFor((f) => f["op"] === "event" && (f["event"] as { type?: string; metrics?: Dashboard["metrics"] }).type === "dashboard.metrics" && (f["event"] as { metrics: Dashboard["metrics"] }).metrics.activeExecutions === before.activeExecutions + 1, 4000);
    expect((delta["event"] as { metrics: Dashboard["metrics"] }).metrics.executions24h).toBe(before.executions24h + 1);
    ws.close();
  });
});
