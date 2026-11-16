import type { ClaimBundle, ExecutionDetail } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LeaseSchedulerService } from "../../src/modules/leases/lease-scheduler.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
let agentId: string;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;

const scheduler = (): LeaseSchedulerService => h.app.get(LeaseSchedulerService);
const exec = async (id: string): Promise<ExecutionDetail> => (await c.get<ExecutionDetail>(`/executions/${id}`)).body;
const openLeases = async (resourceId: string): Promise<Array<{ execution_id: string | null; holder_kind: string }>> =>
  (await h.sql.query<{ execution_id: string | null; holder_kind: string }>("SELECT execution_id, holder_kind FROM nexus.resource_leases WHERE resource_id = $1 AND released_at IS NULL", [resourceId])).rows;
const events = async (id: string): Promise<Array<{ type: string; payload: Record<string, unknown> }>> =>
  (await h.sql.query<{ type: string; payload: Record<string, unknown> }>("SELECT type, payload FROM nexus.execution_events WHERE execution_id = $1 ORDER BY seq", [id])).rows;
/** Test cleanup that does not depend on runner behavior: ends every active execution and frees all leases. */
const cancelAll = async (): Promise<void> => {
  await h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
  await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
};

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  agentId = (await createAgent(c, await scriptedProvider(c))).id;
  env = await seedRunningDesktopEnvironment(h.sql, { name: "lease-env" });
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
});
beforeEach(async () => {
  await cancelAll();
});
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

describe("exclusive-resource leases (T147/T124)", () => {
  it("the database allows one open lease per resource and lets a released one be re-leased", async () => {
    const mk = async (): Promise<string> => (await h.sql.query<{ id: string }>("INSERT INTO nexus.executions (id, owner_id, agent_id, agent_snapshot, task, limits, usage, transcript_version, state, activity, resource_scope) SELECT gen_random_uuid(), owner_id, id, '{}', 't', '{}', '{}', 1, 'queued', 'idle', '[]' FROM nexus.agents WHERE id = $1 RETURNING id", [agentId])).rows[0]?.id ?? "";
    const [a, b] = [await mk(), await mk()];
    await h.sql.query("INSERT INTO nexus.resource_leases (id, resource_id, holder_kind, execution_id) VALUES (gen_random_uuid(), $1, 'execution', $2)", [env.desktop.id, a]);
    await expect(h.sql.query("INSERT INTO nexus.resource_leases (id, resource_id, holder_kind, execution_id) VALUES (gen_random_uuid(), $1, 'execution', $2)", [env.desktop.id, b])).rejects.toThrow(/resource_leases_open_uq/);
    await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE execution_id = $1", [a]);
    await h.sql.query("INSERT INTO nexus.resource_leases (id, resource_id, holder_kind, execution_id) VALUES (gen_random_uuid(), $1, 'execution', $2)", [env.desktop.id, b]);
    await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
    await h.sql.query("UPDATE nexus.executions SET state = 'cancelled' WHERE id IN ($1, $2)", [a, b]);
  });

  it("the first execution leases both exclusive resources; the second waits in `queued` with reason and event", async () => {
    const first = await submit(c, agentId);
    expect((await openLeases(env.desktop.id)).map((l) => l.execution_id)).toEqual([first]);
    expect((await openLeases(env.browser.id)).map((l) => l.execution_id)).toEqual([first]);
    expect((await events(first)).filter((e) => e.type === "resource.acquired")).toHaveLength(2);
    expect((await exec(first)).state).toBe("queued");

    const second = await submit(c, agentId);
    const d = await exec(second);
    expect(d.state).toBe("queued");
    expect(d.activity).toBe("waiting_for_resource");
    expect(d.stateReason).toMatch(/^waiting_for_resource: .*(Desktop|Browser)$/);
    const waiting = (await events(second)).find((e) => e.type === "execution.queued_waiting");
    expect(waiting?.payload).toMatchObject({ resourceName: expect.stringMatching(/(Desktop|Browser)$/) as unknown, waitLimitS: 600 });
    // all-or-nothing: the waiter holds nothing, not even the resource that happened to be free
    expect((await openLeases(env.desktop.id)).map((l) => l.execution_id)).toEqual([first]);
    expect((await openLeases(env.browser.id)).map((l) => l.execution_id)).toEqual([first]);

    // a waiting execution cannot be claimed by a runner
    const claim = await h.internal<{ error?: unknown }>("POST", `/executions/${second}/claim`, { runnerId: "r1", jobKind: "start" }, h.runtimeToken);
    expect(claim.status).toBe(409);

    // the holder ends → leases are released (events) and the waiter is promoted
    expect((await c.post(`/executions/${first}/cancel`)).status).toBe(202);
    expect((await events(first)).filter((e) => e.type === "resource.released")).toHaveLength(2);
    await scheduler().tick();
    const promoted = await exec(second);
    expect(promoted.state).toBe("queued");
    expect(promoted.activity).toBe("idle");
    expect((await openLeases(env.desktop.id)).map((l) => l.execution_id)).toEqual([second]);
    // now claimable, and the claim still works end to end
    const ok = await h.internal<ClaimBundle>("POST", `/executions/${second}/claim`, { runnerId: "r2", jobKind: "start" }, h.runtimeToken);
    expect(ok.status).toBe(200);
    await cancelAll();
    expect(await openLeases(env.desktop.id)).toEqual([]);
  });

  it("waiters are promoted oldest first, one at a time", async () => {
    const holder = await submit(c, agentId);
    const w1 = await submit(c, agentId);
    const w2 = await submit(c, agentId);
    expect((await exec(w1)).activity).toBe("waiting_for_resource");
    await c.post(`/executions/${holder}/cancel`);
    await scheduler().tick();
    expect((await openLeases(env.browser.id)).map((l) => l.execution_id)).toEqual([w1]);
    expect((await exec(w2)).activity).toBe("waiting_for_resource");
    await cancelAll();
    await scheduler().tick();
    await cancelAll();
  });

  it("cancelling a waiting execution frees nothing and leaves the holder alone", async () => {
    const holder = await submit(c, agentId);
    const waiter = await submit(c, agentId);
    expect((await c.post<{ state: string }>(`/executions/${waiter}/cancel`)).body.state).toBe("cancelled");
    expect((await openLeases(env.desktop.id)).map((l) => l.execution_id)).toEqual([holder]);
    await cancelAll();
  });

  it("concurrent submissions: exactly one execution holds the resources", async () => {
    const ids = await Promise.all(Array.from({ length: 5 }, () => submit(c, agentId)));
    const holders = new Set([...(await openLeases(env.desktop.id)), ...(await openLeases(env.browser.id))].map((l) => l.execution_id));
    expect(holders.size).toBe(1);
    const states = await Promise.all(ids.map(exec));
    expect(states.filter((s) => s.activity === "waiting_for_resource")).toHaveLength(4);
    await cancelAll();
    await scheduler().tick();
    await cancelAll();
  });

  it("a waiter past the user's wait limit fails with RESOURCE_UNAVAILABLE", async () => {
    expect((await c.patch("/settings", { resource_wait_limit_s: 1 })).status).toBe(200);
    const holder = await submit(c, agentId);
    const waiter = await submit(c, agentId);
    await scheduler().tick();
    expect((await exec(waiter)).state).toBe("queued");
    await new Promise((r) => setTimeout(r, 1300));
    await scheduler().tick();
    const d = await exec(waiter);
    expect(d.state).toBe("failed");
    expect(d.error).toMatchObject({ code: "RESOURCE_UNAVAILABLE" });
    expect(d.error?.message).toMatch(/Waited longer than 1 s/);
    expect((await openLeases(env.desktop.id)).map((l) => l.execution_id)).toEqual([holder]);
    await c.patch("/settings", { resource_wait_limit_s: 600 });
    await cancelAll();
  });

  it("an execution whose scope has no exclusive resource dispatches immediately and takes no lease", async () => {
    const lone = (await createAgent(c, await scriptedProvider(c, "scripted-2"))).id;
    const id = await submit(c, lone);
    const d = await exec(id);
    expect(d.activity).toBe("idle");
    expect((await h.sql.query("SELECT 1 FROM nexus.resource_leases WHERE execution_id = $1", [id])).rows).toHaveLength(0);
    await cancelAll();
  });
});
