import type { ClaimBundle, ExecutionDetail, HeartbeatResponse } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import type { Queue } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXECUTIONS_QUEUE } from "../../src/infra/queue/queue.module.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/** T182 — pause/resume at a step boundary (FR-017): state, leases, heartbeat control, continue job, error codes. */

let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let agentId: string;

const reset = async (): Promise<void> => {
  await h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
  await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
};
const detail = async (id: string): Promise<ExecutionDetail> => (await c.get<ExecutionDetail>(`/executions/${id}`)).body;
const heartbeat = async (id: string, token: string, runnerId = "runner-test"): Promise<HeartbeatResponse> => (await h.internal<HeartbeatResponse>("POST", `/executions/${id}/heartbeat`, { runnerId }, token)).body;
const openLeases = async (id: string): Promise<string[]> => (await h.sql.query<{ resource_id: string }>("SELECT resource_id FROM nexus.resource_leases WHERE execution_id = $1 AND released_at IS NULL", [id])).rows.map((r) => r.resource_id);
const queue = (): Queue => h.app.get(EXECUTIONS_QUEUE);
const continueJobs = async (id: string): Promise<number> => (await queue().getJobs(["waiting", "delayed", "active", "completed", "prioritized"])).filter((j) => j.name === "continue" && (j.data as { executionId?: string }).executionId === id).length;
const waitFor = async (what: string, fn: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 60; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const code = (r: { body: unknown }): string | undefined => (r.body as { code?: string }).code;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  env = await seedRunningDesktopEnvironment(h.sql, { name: "pause-env" });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  agentId = (await createAgent(c, await scriptedProvider(c), { toolKeys: ["desktop.mouse", "clock.now"] })).id;
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
}, 180_000);
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

describe("pause and resume (T192)", () => {
  it("a pause takes effect at the step boundary, keeps the leases, and resume queues a continue job", async () => {
    await reset();
    const id = await submit(c, agentId);
    const { bundle } = await claimAndStartStep(h, id);
    const leases = await openLeases(id);
    expect(leases).toContain(env.desktop.id);
    expect(await detail(id)).toMatchObject({ state: "running", pauseSupported: true, pauseUnsupportedReason: null, pauseRequestedAt: null });

    const asked = await c.post<{ state: string; pauseRequested: boolean }>(`/executions/${id}/pause`);
    expect(asked.status).toBe(202);
    expect(asked.body).toEqual({ state: "running", pauseRequested: true });
    expect((await detail(id)).pauseRequestedAt).not.toBeNull();
    expect((await heartbeat(id, bundle.executionToken)).controls).toEqual({ cancel: false, pause: true });

    // asking twice is harmless
    expect((await c.post(`/executions/${id}/pause`)).body).toEqual({ state: "running", pauseRequested: true });

    // the runner reaches a step boundary and suspends
    expect((await h.internal("POST", `/executions/${id}/finish`, { outcome: "suspended", reason: "paused" }, bundle.executionToken)).status).toBeLessThan(300);
    expect(await detail(id)).toMatchObject({ state: "paused" });
    expect(await openLeases(id)).toEqual(leases); // exclusive leases are held through `paused`
    expect((await h.sql.query<{ runner_id: string | null }>("SELECT runner_id FROM nexus.executions WHERE id = $1", [id])).rows[0]?.runner_id).toBeNull();
    const types = (await h.sql.query<{ payload: { to?: string } }>("SELECT payload FROM nexus.execution_events WHERE execution_id = $1 AND type = 'execution.state_changed' ORDER BY seq", [id])).rows.map((r) => r.payload.to);
    expect(types.at(-1)).toBe("paused");

    // pausing a paused execution is a no-op, not an error
    expect((await c.post(`/executions/${id}/pause`)).body).toEqual({ state: "paused", pauseRequested: false });

    const resumed = await c.post<{ state: string; pauseRequested: boolean }>(`/executions/${id}/resume`);
    expect(resumed.status).toBe(202);
    expect(resumed.body).toEqual({ state: "running", pauseRequested: false });
    expect(await detail(id)).toMatchObject({ state: "running", pauseRequestedAt: null });
    await waitFor("continue job", async () => (await continueJobs(id)) === 1);

    const claim = await h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "runner-2", jobKind: "continue" }, h.runtimeToken);
    expect(claim.status).toBe(200);
    expect(claim.body.execution.nextStepIndex).toBe(1);
    expect((await heartbeat(id, claim.body.executionToken, "runner-2")).controls.pause).toBe(false);
    expect(await openLeases(id)).toEqual(leases);
  });

  it("resume withdraws a pause that has not taken effect yet", async () => {
    await reset();
    const id = await submit(c, agentId);
    const { bundle } = await claimAndStartStep(h, id);
    await c.post(`/executions/${id}/pause`);
    const back = await c.post<{ state: string; pauseRequested: boolean }>(`/executions/${id}/resume`);
    expect(back.body).toEqual({ state: "running", pauseRequested: false });
    expect((await heartbeat(id, bundle.executionToken)).controls.pause).toBe(false);
    expect(await continueJobs(id)).toBe(0);
  });

  it("an execution suspended on a hold (no runner) pauses immediately", async () => {
    await reset();
    const id = await submit(c, agentId);
    const { bundle } = await claimAndStartStep(h, id);
    await h.internal("POST", `/executions/${id}/finish`, { outcome: "suspended", reason: "held" }, bundle.executionToken);
    expect((await c.post(`/executions/${id}/pause`)).body).toEqual({ state: "paused", pauseRequested: false });
    expect((await detail(id)).state).toBe("paused");
  });

  it("only a running execution can be paused and only a paused one resumed: 409 INVALID_TRANSITION", async () => {
    await reset();
    const queued = await submit(c, agentId);
    const p1 = await c.post(`/executions/${queued}/pause`);
    expect(p1.status).toBe(409);
    expect(code(p1)).toBe("INVALID_TRANSITION");
    const r1 = await c.post(`/executions/${queued}/resume`);
    expect(r1.status).toBe(409);
    expect(code(r1)).toBe("INVALID_TRANSITION");

    await reset();
    const done = await submit(c, agentId);
    const { bundle } = await claimAndStartStep(h, done);
    await h.internal("POST", `/executions/${done}/finish`, { outcome: "completed", result: "ok" }, bundle.executionToken);
    for (const verb of ["pause", "resume"]) {
      const r = await c.post(`/executions/${done}/${verb}`);
      expect(r.status).toBe(409);
      expect(code(r)).toBe("INVALID_TRANSITION");
    }
    expect((await c.post("/executions/00000000-0000-4000-8000-000000000000/pause")).status).toBe(404);
  });

  it("an execution waiting for approval cannot be paused", async () => {
    await reset();
    const id = await submit(c, agentId);
    await claimAndStartStep(h, id);
    await h.sql.query("UPDATE nexus.executions SET state = 'waiting_for_approval', runner_id = NULL, runner_lease_expires_at = NULL WHERE id = $1", [id]);
    const r = await c.post(`/executions/${id}/pause`);
    expect(r.status).toBe(409);
    expect(code(r)).toBe("INVALID_TRANSITION");
  });

  it("a mechanism without durable suspension answers 409 PAUSE_UNSUPPORTED and says so in the detail", async () => {
    await reset();
    const id = await submit(c, agentId);
    await claimAndStartStep(h, id);
    await h.sql.query("UPDATE nexus.executions SET agent_snapshot = jsonb_set(agent_snapshot, '{providerKind}', '\"mystery_engine\"') WHERE id = $1", [id]);
    const r = await c.post(`/executions/${id}/pause`);
    expect(r.status).toBe(409);
    expect(code(r)).toBe("PAUSE_UNSUPPORTED");
    const d = await detail(id);
    expect(d.pauseSupported).toBe(false);
    expect(d.pauseUnsupportedReason).toMatch(/durable suspension/);
    expect(d.pauseRequestedAt).toBeNull();
    // cancel stays available
    expect((await c.post(`/executions/${id}/cancel`)).status).toBe(202);
  });

  it("a paused execution can still be cancelled and releases its leases", async () => {
    await reset();
    const id = await submit(c, agentId);
    const { bundle } = await claimAndStartStep(h, id);
    await c.post(`/executions/${id}/pause`);
    await h.internal("POST", `/executions/${id}/finish`, { outcome: "suspended", reason: "paused" }, bundle.executionToken);
    expect((await c.post<{ state: string }>(`/executions/${id}/cancel`)).body.state).toBe("cancelled");
    expect(await openLeases(id)).toEqual([]);
  });
});
