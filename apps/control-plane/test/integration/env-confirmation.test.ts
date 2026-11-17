import type { Problem } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ConfirmService } from "../../src/modules/environments/confirm.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { createAgent, loggedInClient, scriptedProvider } from "../helpers/scenario.js";

/**
 * T196: `409 CONFIRMATION_REQUIRED` for stop / restart / delete while executions use the environment, with the affected
 * executions and a `confirmToken` that is valid for 2 minutes and bound to ONE action on ONE target (FR-026).
 */
let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let agentId: string;
let seq = 0;

type Seeded = Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
interface Confirmation extends Problem { context: { action: string; target: { kind: string; id: string; name: string }; affected: { executions: Array<{ id: string; agentName: string; state: string }>; agents: Array<{ id: string; name: string }> }; confirmToken: string; expiresAt: string } }

/** A running environment (and its fake container) the agent has been granted. */
async function newEnv(): Promise<Seeded> {
  const env = await seedRunningDesktopEnvironment(h.sql, { name: `confirm-env-${String(++seq)}`, includeM2: true, containerId: "c".repeat(64), networkId: "n".repeat(64) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
  return env;
}
const status = async (id: string): Promise<string> => (await h.sql.query<{ status: string }>("SELECT status FROM nexus.environments WHERE id = $1", [id])).rows[0]?.status ?? "gone";
const waitStatus = async (id: string, want: string): Promise<void> => {
  for (let i = 0; i < 100; i++) {
    if ((await status(id)) === want) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`environment ${id} did not reach ${want}; is ${await status(id)}`);
};
/** An execution whose scope is exactly this environment's resources (submitted, never picked up by a worker). */
const useEnv = async (env: Seeded): Promise<string> => {
  const r = await c.post<{ executionId: string }>(`/agents/${agentId}/executions`, { task: "work", resourceScope: [env.desktop.id, env.browser.id] });
  expect(r.status).toBe(202);
  return r.body.executionId;
};
const events = async (exec: string): Promise<Array<{ type: string; resource_id: string | null; payload: { reason?: string } }>> =>
  (await h.sql.query<{ type: string; resource_id: string | null; payload: { reason?: string } }>("SELECT type, resource_id, payload FROM nexus.execution_events WHERE execution_id = $1 ORDER BY seq", [exec])).rows;
const cancelAll = async (): Promise<void> => {
  await h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
};

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  agentId = (await createAgent(c, await scriptedProvider(c), { toolKeys: ["desktop.screenshot", "desktop.mouse", "clock.now"] })).id;
}, 120_000);
beforeEach(async () => {
  await cancelAll();
});
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

describe("no work in progress → no confirmation", () => {
  it("an idle environment stops, restarts and deletes straight away", async () => {
    const a = await newEnv();
    expect((await c.post(`/environments/${a.id}/stop`)).status).toBe(202);
    await waitStatus(a.id, "stopped");
    expect((await c.delete(`/environments/${a.id}`)).status).toBe(202);
    await waitStatus(a.id, "gone");

    const b = await newEnv();
    expect((await c.post(`/environments/${b.id}/restart`)).status).toBe(202);
    await waitStatus(b.id, "restarting");
    await waitStatus(b.id, "running");
  });
});

describe("work in progress → CONFIRMATION_REQUIRED", () => {
  it.each(["stop", "restart"] as const)("%s answers 409 with the affected execution and a token, and changes nothing", async (action) => {
    const env = await newEnv();
    const exec = await useEnv(env);
    const r = await c.post<Confirmation>(`/environments/${env.id}/${action}`);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "CONFIRMATION_REQUIRED", status: 409 });
    expect(r.body.context.action).toBe(`environment.${action}`);
    expect(r.body.context.target).toMatchObject({ kind: "environment", id: env.id });
    expect(r.body.context.affected.executions.map((e) => e.id)).toEqual([exec]);
    expect(r.body.context.affected.executions[0]?.agentName).toBeTruthy();
    expect(r.body.context.affected.agents.map((a) => a.id)).toEqual([agentId]);
    expect(r.body.context.confirmToken.length).toBeGreaterThan(20);
    const ttlMs = Date.parse(r.body.context.expiresAt) - Date.now();
    expect(ttlMs).toBeGreaterThan(110_000);
    expect(ttlMs).toBeLessThanOrEqual(120_000);
    expect(await status(env.id)).toBe("running");
    expect(rt.calls.filter((x) => x.includes(`/environments/${env.id}/`) && /stop|restart/.test(x))).toEqual([]);
    expect((await events(exec)).some((e) => e.type === "resource.unavailable")).toBe(false);
  });

  it("delete answers 409 too, and the environment keeps all its resources", async () => {
    const env = await newEnv();
    await useEnv(env);
    const r = await c.delete<Confirmation>(`/environments/${env.id}`);
    expect(r.status).toBe(409);
    expect(r.body.context.action).toBe("environment.delete");
    expect(await status(env.id)).toBe("running");
    expect((await h.sql.query("SELECT 1 FROM nexus.resources WHERE origin_id = $1 AND deleted_at IS NULL", [env.id])).rowCount).toBe(4);
  });

  it("repeating with the token proceeds; the execution is told the resources became unavailable", async () => {
    const env = await newEnv();
    const exec = await useEnv(env);
    const first = await c.post<Confirmation>(`/environments/${env.id}/stop`);
    const done = await c.post(`/environments/${env.id}/stop?confirmToken=${encodeURIComponent(first.body.context.confirmToken)}`);
    expect(done.status).toBe(202);
    await waitStatus(env.id, "stopped");
    const told = (await events(exec)).filter((e) => e.type === "resource.unavailable");
    expect(told.map((e) => e.resource_id).sort()).toEqual([env.desktop.id, env.browser.id].sort());
    expect(told.every((e) => e.payload.reason === "The environment was stopped")).toBe(true);
    const audit = await h.sql.query<{ details: { confirmed?: boolean; affectedExecutions?: string[] } }>("SELECT details FROM nexus.audit_records WHERE action = 'environment.stopped' AND target_id = $1", [env.id]);
    expect(audit.rows[0]?.details).toMatchObject({ confirmed: true, affectedExecutions: [exec] });
  });

  it("restart with the token goes restarting → running and tells the execution it is restarting", async () => {
    const env = await newEnv();
    const exec = await useEnv(env);
    const first = await c.post<Confirmation>(`/environments/${env.id}/restart`);
    expect((await c.post(`/environments/${env.id}/restart?confirmToken=${encodeURIComponent(first.body.context.confirmToken)}`)).status).toBe(202);
    await waitStatus(env.id, "running");
    const told = (await events(exec)).filter((e) => e.type === "resource.unavailable");
    expect(told).toHaveLength(2);
    expect(told.every((e) => e.payload.reason === "The environment is restarting")).toBe(true);
    expect((await h.sql.query<{ status: string }>("SELECT status FROM nexus.resources WHERE origin_id = $1", [env.id])).rows.every((r) => r.status === "available")).toBe(true);
  });

  it("delete with the token removes the environment and tells the execution", async () => {
    const env = await newEnv();
    const exec = await useEnv(env);
    const first = await c.delete<Confirmation>(`/environments/${env.id}`);
    const done = await c.delete<{ agentsLosingAccess: Array<{ id: string }> }>(`/environments/${env.id}?confirmToken=${encodeURIComponent(first.body.context.confirmToken)}`);
    expect(done.status).toBe(202);
    expect(done.body.agentsLosingAccess.map((a) => a.id)).toEqual([agentId]);
    await waitStatus(env.id, "gone");
    expect((await events(exec)).filter((e) => e.type === "resource.unavailable").every((e) => e.payload.reason === "The environment was deleted")).toBe(true);
  });
});

describe("the token is bound to one action, one target and two minutes", () => {
  it("a stop token does not authorize restart or delete of the same environment", async () => {
    const env = await newEnv();
    await useEnv(env);
    const stop = (await c.post<Confirmation>(`/environments/${env.id}/stop`)).body.context.confirmToken;
    const t = encodeURIComponent(stop);
    const asRestart = await c.post<Confirmation>(`/environments/${env.id}/restart?confirmToken=${t}`);
    expect(asRestart.status).toBe(409);
    expect(asRestart.body.context.confirmToken).not.toBe(stop);
    expect((await c.delete(`/environments/${env.id}?confirmToken=${t}`)).status).toBe(409);
    expect(await status(env.id)).toBe("running");
  });

  it("a token for one environment does not work on another", async () => {
    const a = await newEnv();
    const b = await newEnv();
    await useEnv(a);
    await useEnv(b);
    const tokenA = (await c.post<Confirmation>(`/environments/${a.id}/stop`)).body.context.confirmToken;
    expect((await c.post(`/environments/${b.id}/stop?confirmToken=${encodeURIComponent(tokenA)}`)).status).toBe(409);
    expect(await status(b.id)).toBe("running");
  });

  it("tampered, truncated and garbage tokens are refused (and answered with a fresh token)", async () => {
    const env = await newEnv();
    await useEnv(env);
    const good = (await c.post<Confirmation>(`/environments/${env.id}/stop`)).body.context.confirmToken;
    const [payload, mac] = good.split(".") as [string, string];
    for (const bad of [`${payload}.${mac.slice(0, -2)}AA`, `${payload}x.${mac}`, payload, "garbage", `${good}.extra`, "a.b"]) {
      const r = await c.post<Confirmation>(`/environments/${env.id}/stop?confirmToken=${encodeURIComponent(bad)}`);
      expect(r.status, bad).toBe(409);
      expect(r.body.code).toBe("CONFIRMATION_REQUIRED");
    }
    expect(await status(env.id)).toBe("running");
  });

  it("an expired token (after 2 minutes) is refused", async () => {
    const env = await newEnv();
    await useEnv(env);
    const confirm = h.app.get(ConfirmService);
    const token = (await c.post<Confirmation>(`/environments/${env.id}/stop`)).body.context.confirmToken;
    confirm.now = () => Date.now() + 121_000;
    try {
      const late = await c.post<Confirmation>(`/environments/${env.id}/stop?confirmToken=${encodeURIComponent(token)}`);
      expect(late.status).toBe(409);
      expect(late.body.detail).toMatch(/expired/i);
      expect(await status(env.id)).toBe("running");
    } finally {
      confirm.now = Date.now;
    }
    // just inside the window still works
    confirm.now = () => Date.now() + 119_000;
    try {
      expect((await c.post(`/environments/${env.id}/stop?confirmToken=${encodeURIComponent(token)}`)).status).toBe(202);
    } finally {
      confirm.now = Date.now;
    }
  });

  it("a malformed confirmToken query is a plain validation error, not a bypass", async () => {
    const env = await newEnv();
    await useEnv(env);
    expect((await c.post(`/environments/${env.id}/stop?confirmToken=`)).status).toBe(400);
    expect((await c.post(`/environments/${env.id}/stop?confirmToken=${"x".repeat(600)}`)).status).toBe(400);
    expect((await c.post(`/environments/${env.id}/stop?force=true`)).status).toBe(400);
    expect(await status(env.id)).toBe("running");
  });
});

describe("only live executions count", () => {
  it("a finished execution does not require confirmation", async () => {
    const env = await newEnv();
    const exec = await useEnv(env);
    await h.sql.query("UPDATE nexus.executions SET state = 'completed' WHERE id = $1", [exec]);
    expect((await c.post(`/environments/${env.id}/stop`)).status).toBe(202);
    await waitStatus(env.id, "stopped");
  });

  it("an execution that does not use this environment does not require it", async () => {
    const a = await newEnv();
    const b = await newEnv();
    await useEnv(a);
    expect((await c.post(`/environments/${b.id}/stop`)).status).toBe(202);
    await waitStatus(b.id, "stopped");
    expect(await status(a.id)).toBe("running");
  });

  it("environment detail lists the active executions and the agents with access", async () => {
    const env = await newEnv();
    const exec = await useEnv(env);
    const d = (await c.get<{ activeExecutions: Array<{ id: string }>; agentsWithAccess: Array<{ id: string }> }>(`/environments/${env.id}`)).body;
    expect(d.activeExecutions.map((e) => e.id)).toEqual([exec]);
    expect(d.agentsWithAccess.map((a) => a.id)).toEqual([agentId]);
  });
});

describe("state rules", () => {
  it("stop/restart need a running environment, delete a settled one; unknown ids are 404", async () => {
    const env = await newEnv();
    await h.sql.query("UPDATE nexus.environments SET status = 'stopped' WHERE id = $1", [env.id]);
    expect((await c.post(`/environments/${env.id}/stop`)).status).toBe(409);
    expect((await c.post(`/environments/${env.id}/restart`)).status).toBe(409);
    await h.sql.query("UPDATE nexus.environments SET status = 'starting' WHERE id = $1", [env.id]);
    expect((await c.delete(`/environments/${env.id}`)).status).toBe(409);
    expect((await c.post(`/environments/00000000-0000-4000-8000-000000000000/restart`)).status).toBe(404);
    expect((await c.delete(`/environments/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
  });
});
