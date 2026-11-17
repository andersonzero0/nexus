import type { ToolCallResponse } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import type { Queue } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXECUTIONS_QUEUE } from "../../src/infra/queue/queue.module.js";
import { EnvironmentsService } from "../../src/modules/environments/environments.service.js";
import { LeaseSchedulerService } from "../../src/modules/leases/lease-scheduler.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let agentId: string;

const leases = async (resourceId: string): Promise<Array<{ holder_kind: string; execution_id: string | null }>> =>
  (await h.sql.query<{ holder_kind: string; execution_id: string | null }>("SELECT holder_kind, execution_id FROM nexus.resource_leases WHERE resource_id = $1 AND released_at IS NULL", [resourceId])).rows;
const execEvents = async (id: string): Promise<Array<{ type: string; resource_id: string | null }>> =>
  (await h.sql.query<{ type: string; resource_id: string | null }>("SELECT type, resource_id FROM nexus.execution_events WHERE execution_id = $1 ORDER BY seq", [id])).rows;
const reset = async (): Promise<void> => {
  await h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
  await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
  await h.sql.query("UPDATE nexus.resources SET status = 'available' WHERE origin_id = $1", [env.id]);
};
const control = (id: string, method: "POST" | "DELETE"): Promise<{ status: number; body: { leaseId?: string } }> =>
  method === "POST" ? c.post<{ leaseId?: string }>(`/resources/${id}/control`) : c.delete<{ leaseId?: string }>(`/resources/${id}/control`);

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  env = await seedRunningDesktopEnvironment(h.sql, { name: "ctl-env" });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  agentId = (await createAgent(c, await scriptedProvider(c), { toolKeys: ["desktop.screenshot", "desktop.mouse", "clock.now"] })).id;
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
}, 120_000);
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

describe("user take-control (T154)", () => {
  it("displaces the running execution, holds its calls, and restores everything on return", async () => {
    await reset();
    const exec = await submit(c, agentId);
    const { bundle, stepId } = await claimAndStartStep(h, exec);
    const call = (id: string, tool: string, input: unknown): Promise<{ status: number; body: ToolCallResponse }> =>
      h.internal<ToolCallResponse>("POST", `/executions/${exec}/tool-calls`, { idempotencyKey: `${exec}:${id}`, stepId, toolCallId: id, toolKey: tool, input }, bundle.executionToken);
    expect((await leases(env.desktop.id)).map((l) => l.execution_id)).toEqual([exec]);

    const taken = await control(env.desktop.id, "POST");
    expect(taken.status).toBe(200);
    expect(taken.body.leaseId).toMatch(/^[0-9a-f-]{36}$/);
    // desktop AND browser are held by the user: they share one screen
    expect((await leases(env.desktop.id)).map((l) => l.holder_kind)).toEqual(["user_control"]);
    expect((await leases(env.browser.id)).map((l) => l.holder_kind)).toEqual(["user_control"]);
    const evs = await execEvents(exec);
    expect(evs.filter((e) => e.type === "resource.control_taken").map((e) => e.resource_id).sort()).toEqual([env.desktop.id, env.browser.id].sort());
    const detail = (await c.get<{ activity: string; state: string }>(`/executions/${exec}`)).body;
    expect(detail).toMatchObject({ state: "running", activity: "held_by_user" });
    expect((await c.get<{ heldByUser: boolean }>(`/resources/${env.desktop.id}`)).body.heldByUser).toBe(true);

    // taking control twice is idempotent
    expect((await control(env.desktop.id, "POST")).body.leaseId).toBe(taken.body.leaseId);
    expect(await leases(env.desktop.id)).toHaveLength(1);

    // agent operations are held, not denied or executed
    expect((await call("t1", "desktop.mouse", { action: "click", x: 5, y: 5 })).body).toMatchObject({ status: "held", reason: "user_control" });
    expect((await call("t1", "desktop.mouse", { action: "click", x: 5, y: 5 })).body).toMatchObject({ status: "held", reason: "user_control" });
    expect((await h.sql.query<{ status: string }>("SELECT status FROM nexus.tool_invocations WHERE execution_id = $1", [exec])).rows.map((r) => r.status)).toEqual(["held"]);

    // the runner suspends on the hold and lets go of the execution
    expect((await h.internal("POST", `/executions/${exec}/finish`, { outcome: "suspended", reason: "held" }, bundle.executionToken)).status).toBeLessThan(300);
    const after = (await h.sql.query<{ state: string; runner_id: string | null }>("SELECT state, runner_id FROM nexus.executions WHERE id = $1", [exec])).rows[0];
    expect(after).toMatchObject({ state: "running", runner_id: null });

    // hand control back: leases return to the execution, events say so, a continue job is queued
    expect((await control(env.desktop.id, "DELETE")).status).toBe(204);
    expect((await leases(env.desktop.id)).map((l) => `${l.holder_kind}:${l.execution_id ?? ""}`)).toEqual([`execution:${exec}`]);
    expect((await leases(env.browser.id)).map((l) => l.execution_id)).toEqual([exec]);
    expect((await execEvents(exec)).filter((e) => e.type === "resource.control_returned")).toHaveLength(2);
    expect((await c.get<{ activity: string }>(`/executions/${exec}`)).body.activity).not.toBe("held_by_user");
    expect((await c.get<{ heldByUser: boolean }>(`/resources/${env.desktop.id}`)).body.heldByUser).toBe(false);
    const queue: Queue = h.app.get(EXECUTIONS_QUEUE);
    const queued = async (): Promise<boolean> => (await queue.getJobs(["waiting", "delayed", "active", "completed", "prioritized"])).some((j) => j.name === "continue" && (j.data as { executionId?: string }).executionId === exec);
    // queued after the release commits, off the request path
    for (let i = 0; i < 50 && !(await queued()); i++) await new Promise((r) => setTimeout(r, 100));
    expect(await queued()).toBe(true);

    // releasing again is a no-op
    expect((await control(env.desktop.id, "DELETE")).status).toBe(204);
  }, 60_000);

  it("a queued execution cannot start while the user holds the screen, and an ended execution is not resurrected", async () => {
    await reset();
    await control(env.desktop.id, "POST");
    const waiter = await submit(c, agentId);
    expect((await c.get<{ activity: string }>(`/executions/${waiter}`)).body.activity).toBe("waiting_for_resource");
    await control(env.desktop.id, "DELETE");
    await h.app.get(LeaseSchedulerService).tick();
    // freed screen goes to the waiter
    expect((await leases(env.desktop.id)).map((l) => l.execution_id)).toEqual([waiter]);

    // an execution that ended while the user was in control gets nothing back
    await reset();
    const gone = await submit(c, agentId);
    await control(env.desktop.id, "POST");
    expect((await c.post(`/executions/${gone}/cancel`)).status).toBe(202);
    await control(env.desktop.id, "DELETE");
    expect(await leases(env.desktop.id)).toEqual([]);
  }, 60_000);

  it("is only possible on a running environment's desktop or browser", async () => {
    await reset();
    await h.sql.query("UPDATE nexus.resources SET status = 'unavailable' WHERE origin_id = $1", [env.id]);
    expect((await control(env.desktop.id, "POST")).status).toBe(409);
    await reset();
    expect((await control("00000000-0000-4000-8000-000000000000", "POST")).status).toBe(404);
    expect((await control("not-a-uuid", "POST")).status).toBe(400);
    expect((await h.client().post(`/resources/${env.desktop.id}/control`)).status).toBe(401);
    const manual = (await h.sql.query<{ id: string }>("INSERT INTO nexus.resources (id, owner_id, type, origin_kind, name, status) SELECT gen_random_uuid(), owner_id, 'terminal', 'manual', 'm', 'available' FROM nexus.resources LIMIT 1 RETURNING id")).rows[0]?.id ?? "";
    expect((await control(manual, "POST")).status).toBe(422);
  }, 60_000);

  it("stopping the environment ends user control", async () => {
    await reset();
    await control(env.desktop.id, "POST");
    expect(await leases(env.desktop.id)).toHaveLength(1);
    await h.sql.query("UPDATE nexus.environments SET status = 'stopping' WHERE id = $1", [env.id]);
    const svc = h.app.get<{ notify(row: unknown): void }>(EnvironmentsService);
    const row = (await h.sql.query("SELECT * FROM nexus.environments WHERE id = $1", [env.id])).rows[0] as { id: string; owner_id: string; status: string; status_reason: string | null };
    svc.notify({ id: row.id, ownerId: row.owner_id, status: "stopped", statusReason: null });
    await new Promise((r) => setTimeout(r, 500));
    expect(await leases(env.desktop.id)).toEqual([]);
    await h.sql.query("UPDATE nexus.environments SET status = 'running' WHERE id = $1", [env.id]);
  }, 60_000);
});
