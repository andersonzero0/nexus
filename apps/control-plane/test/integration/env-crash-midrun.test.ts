import type { ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import type { Queue } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import { EXECUTIONS_QUEUE } from "../../src/infra/queue/queue.module.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeEnvAgent } from "../helpers/fake-env-agent.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/**
 * T198 (spec edge case): an environment stops or crashes while an execution is using it. The resource becomes
 * `unavailable`, the operation in flight FAILS with the reason (it is not left hanging), the execution's timeline
 * records the event, and the execution CONTINUES explicitly — its next call on the resource is held (and resumes when
 * the environment is back) or denied (when it is gone). Never silent.
 */
let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let envAgent: FakeEnvAgent;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let agentId: string;

interface Run {
  readonly exec: string;
  readonly bundle: ClaimBundle;
  readonly stepId: string;
  call(toolCallId: string, tool: string, input: unknown): Promise<ToolCallResponse>;
}

const restoreEnv = async (): Promise<void> => {
  await h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
  await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
  await h.sql.query("UPDATE nexus.environments SET status = 'running', status_reason = NULL WHERE id = $1", [env.id]);
  await h.sql.query("UPDATE nexus.resources SET status = 'available', deleted_at = NULL WHERE origin_id = $1", [env.id]);
  await h.sql.query("UPDATE nexus.permission_grants SET revoked_at = NULL, revoked_by = NULL WHERE resource_id = ANY($1)", [env.resources.map((r) => r.id)]);
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  envAgent.hits.length = 0;
  envAgent.hangInput = false;
  envAgent.releaseHung();
};
const startRun = async (): Promise<Run> => {
  const exec = await submit(c, agentId);
  const { bundle, stepId } = await claimAndStartStep(h, exec);
  return {
    exec, bundle, stepId,
    call: async (toolCallId, tool, input) => (await h.internal<ToolCallResponse>("POST", `/executions/${exec}/tool-calls`, { idempotencyKey: `${exec}:${toolCallId}`, stepId, toolCallId, toolKey: tool, input }, bundle.executionToken)).body,
  };
};
const waitFor = async (what: string, fn: () => boolean | Promise<boolean>, ms = 6000): Promise<void> => {
  for (let t = 0; t < ms; t += 50) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const events = async (id: string): Promise<Array<{ type: string; resource_id: string | null; payload: Record<string, unknown> }>> =>
  (await h.sql.query<{ type: string; resource_id: string | null; payload: Record<string, unknown> }>("SELECT type, resource_id, payload FROM nexus.execution_events WHERE execution_id = $1 ORDER BY seq", [id])).rows;
const envRow = async (): Promise<{ status: string; status_reason: string | null }> => (await h.sql.query<{ status: string; status_reason: string | null }>("SELECT status, status_reason FROM nexus.environments WHERE id = $1", [env.id])).rows[0] ?? { status: "gone", status_reason: null };
const invocations = async (id: string): Promise<Array<{ status: string; error: { code?: string; message?: string } | null }>> =>
  (await h.sql.query<{ status: string; error: { code?: string; message?: string } | null }>("SELECT status, error FROM nexus.tool_invocations WHERE execution_id = $1 ORDER BY requested_at", [id])).rows;
const leases = async (resourceId: string): Promise<string[]> => (await h.sql.query<{ holder_kind: string }>("SELECT holder_kind FROM nexus.resource_leases WHERE resource_id = $1 AND released_at IS NULL", [resourceId])).rows.map((r) => r.holder_kind);
const queue = (): Queue => h.app.get(EXECUTIONS_QUEUE);
const continueJobs = async (id: string): Promise<number> => (await queue().getJobs(["waiting", "delayed", "active", "completed", "prioritized"])).filter((j) => j.name === "continue" && (j.data as { executionId?: string }).executionId === id).length;

/** Starts a mouse click that the fake env-agent accepts but never answers; resolves once it is truly in flight. */
const startInFlight = async (r: Run, id = "k1"): Promise<{ pending: Promise<ToolCallResponse> }> => {
  envAgent.hangInput = true;
  const pending = r.call(id, "desktop.mouse", { action: "click", x: 5, y: 5 });
  await waitFor("the operation to reach the environment", () => envAgent.inputHits().length === 1);
  return { pending }; // wrapped: returning the promise itself would make `await` wait for the call to finish
};

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  envAgent = new FakeEnvAgent();
  await envAgent.start();
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  rt.endpoints = { envAgentUrl: envAgent.url, streamUrl: "http://127.0.0.1:1" };
  await rt.untilSubscribed();
  const crypto = h.app.get<CryptoService>(CRYPTO);
  env = await seedRunningDesktopEnvironment(h.sql, { name: "crash-env", includeM2: true, containerId: "c".repeat(64), networkId: "n".repeat(64), seal: (p) => crypto.encrypt(p) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  agentId = (await createAgent(c, await scriptedProvider(c), { toolKeys: ["desktop.mouse", "desktop.screenshot", "clock.now"] })).id;
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
}, 180_000);
beforeEach(async () => {
  await restoreEnv();
});
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (envAgent as FakeEnvAgent | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

describe("the container dies while an operation is in flight", () => {
  it("fails the call with the reason (no hang), marks resources unavailable and the environment failed, and records it in the timeline", async () => {
    const r = await startRun();
    const { pending } = await startInFlight(r);

    rt.emit({ environmentId: env.id, kind: "died", detail: { exitCode: 137 } });
    const res = await pending; // returns because the platform aborted the call, not because a socket timed out
    expect(res).toMatchObject({ status: "failed", error: { code: "RESOURCE_UNAVAILABLE" } });
    expect((res as { error: { message: string } }).error.message).toMatch(/exited unexpectedly/);

    expect((await invocations(r.exec)).map((i) => i.status)).toEqual(["failed"]);
    await waitFor("environment failed", async () => (await envRow()).status === "failed");
    expect((await envRow()).status_reason).toMatch(/exited unexpectedly/);
    const statuses = (await h.sql.query<{ type: string; status: string }>("SELECT type, status FROM nexus.resources WHERE origin_id = $1", [env.id])).rows;
    expect(statuses.every((s) => s.status === "unavailable")).toBe(true);

    const evs = await events(r.exec);
    const lost = evs.filter((e) => e.type === "resource.unavailable");
    expect(lost.map((e) => e.resource_id).sort()).toEqual([env.desktop.id, env.browser.id].sort());
    expect(lost.every((e) => typeof e.payload["reason"] === "string" && /exited unexpectedly/.test(e.payload["reason"]))).toBe(true);
    expect(evs.filter((e) => e.type === "tool.failed")).toHaveLength(1);
    expect(evs.findIndex((e) => e.type === "tool.executing")).toBeLessThan(evs.findIndex((e) => e.type === "tool.failed"));
  });

  it("an out-of-memory kill says so", async () => {
    const r = await startRun();
    const { pending } = await startInFlight(r);
    rt.emit({ environmentId: env.id, kind: "oom" });
    expect((await pending)).toMatchObject({ status: "failed", error: { code: "RESOURCE_UNAVAILABLE", message: expect.stringMatching(/out of memory/) as string } });
    expect((await events(r.exec)).filter((e) => e.type === "resource.unavailable").every((e) => /out of memory/.test(String(e.payload["reason"])))).toBe(true);
  });

  it("the execution continues: it keeps running and its next call on the resource is held, never silently dropped", async () => {
    const r = await startRun();
    const { pending } = await startInFlight(r);
    rt.emit({ environmentId: env.id, kind: "died" });
    await pending;
    await waitFor("environment failed", async () => (await envRow()).status === "failed");

    const detail = (await c.get<{ state: string }>(`/executions/${r.exec}`)).body;
    expect(detail.state).toBe("running");
    envAgent.hangInput = false;
    const next = await r.call("k2", "desktop.mouse", { action: "click", x: 1, y: 1 });
    expect(next).toMatchObject({ status: "held", reason: "resource_unavailable" });
    expect((await events(r.exec)).some((e) => e.type === "tool.held")).toBe(true);
    expect(envAgent.inputHits()).toHaveLength(1); // the held call never reached the environment
    // its exclusive lease is kept so nobody else can take the desktop while it waits
    expect(await leases(env.desktop.id)).toEqual(["execution"]);
  });

  it("when the environment comes back, the held call is resumed (a continue job is queued) and then runs", async () => {
    const r = await startRun();
    const { pending } = await startInFlight(r);
    rt.emit({ environmentId: env.id, kind: "died" });
    await pending;
    await waitFor("environment failed", async () => (await envRow()).status === "failed");
    envAgent.hangInput = false;
    expect(await r.call("k2", "desktop.mouse", { action: "click", x: 1, y: 1 })).toMatchObject({ status: "held" });
    // the runner suspends on the hold and lets go of the execution
    expect((await h.internal("POST", `/executions/${r.exec}/finish`, { outcome: "suspended", reason: "held" }, r.bundle.executionToken)).status).toBeLessThan(300);

    expect((await c.post(`/environments/${env.id}/start`)).status).toBe(202);
    await waitFor("running again", async () => (await envRow()).status === "running");
    await waitFor("continue job", async () => (await continueJobs(r.exec)) >= 1);
    expect((await h.sql.query<{ status: string }>("SELECT status FROM nexus.resources WHERE origin_id = $1", [env.id])).rows.every((x) => x.status === "available")).toBe(true);
  });

  it("a user's take-control on the environment ends when it dies", async () => {
    expect((await c.post(`/resources/${env.desktop.id}/control`)).status).toBe(200);
    expect(await leases(env.desktop.id)).toEqual(["user_control"]);
    rt.emit({ environmentId: env.id, kind: "died" });
    await waitFor("environment failed", async () => (await envRow()).status === "failed");
    await waitFor("control released", async () => (await leases(env.desktop.id)).length === 0);
  });

  it("executions that do not use the environment are not told anything", async () => {
    const other = await seedRunningDesktopEnvironment(h.sql, { name: "other-env", containerId: "d".repeat(64), seal: (p) => h.app.get<CryptoService>(CRYPTO).encrypt(p) });
    rt.envs.set(other.id, { id: other.id, secrets: other.secrets, state: "running" });
    const a2 = (await createAgent(c, await scriptedProvider(c, "p2"), { toolKeys: ["desktop.mouse", "clock.now"] })).id;
    await seedDesktopAndBrowserGrants(h.sql, { ownerId: other.ownerId, agentId: a2, desktopResourceId: other.desktop.id, browserResourceId: other.browser.id });
    const exec = await submit(c, a2);
    rt.emit({ environmentId: env.id, kind: "died" });
    await waitFor("environment failed", async () => (await envRow()).status === "failed");
    expect((await events(exec)).some((e) => e.type === "resource.unavailable")).toBe(false);
  });
});

describe("the user stops or deletes the environment while an operation is in flight", () => {
  it("stop (confirmed): the in-flight call fails with 'stopped'", async () => {
    const r = await startRun();
    const { pending } = await startInFlight(r);
    const ask = await c.post<{ context: { confirmToken: string } }>(`/environments/${env.id}/stop`);
    expect(ask.status).toBe(409);
    expect((await c.post(`/environments/${env.id}/stop?confirmToken=${encodeURIComponent(ask.body.context.confirmToken)}`)).status).toBe(202);
    expect(await pending).toMatchObject({ status: "failed", error: { code: "RESOURCE_UNAVAILABLE", message: "The environment was stopped" } });
    await waitFor("stopped", async () => (await envRow()).status === "stopped");
    expect((await events(r.exec)).filter((e) => e.type === "resource.unavailable").every((e) => e.payload["reason"] === "The environment was stopped")).toBe(true);
  });

  it("delete (confirmed): the in-flight call fails, the execution's grants are revoked and the replayed call is denied, not held forever", async () => {
    const r = await startRun();
    const { pending } = await startInFlight(r);
    const ask = await c.delete<{ context: { confirmToken: string } }>(`/environments/${env.id}`);
    expect((await c.delete(`/environments/${env.id}?confirmToken=${encodeURIComponent(ask.body.context.confirmToken)}`)).status).toBe(202);
    expect(await pending).toMatchObject({ status: "failed", error: { code: "RESOURCE_UNAVAILABLE", message: "The environment was deleted" } });
    const evs = await events(r.exec);
    expect(evs.filter((e) => e.type === "grant.revoked")).toHaveLength(2);
    expect(evs.filter((e) => e.type === "resource.released").length).toBeGreaterThan(0);
    envAgent.hangInput = false;
    const next = await r.call("k2", "desktop.mouse", { action: "click", x: 1, y: 1 });
    expect(next.status).toBe("denied");
    expect(envAgent.inputHits()).toHaveLength(1);
    await waitFor("row removed", async () => (await envRow()).status === "gone");
    // restoring for the following tests is impossible once the row is gone: this test must stay last
  });
});
