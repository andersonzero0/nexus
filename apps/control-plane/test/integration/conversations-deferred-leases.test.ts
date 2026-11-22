import type { ExecutionDetail } from "@nexus/contracts";
import { createConversation, getConversation, seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, waitForIdle, waitForTurnEnd } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import { LeaseSchedulerService } from "../../src/modules/leases/lease-scheduler.service.js";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { FakeEnvAgent } from "../helpers/fake-env-agent.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { submit } from "../helpers/scenario.js";

/** R7: a turn leases exclusive resources lazily and all-or-nothing, so a plain reply never waits for or holds a desktop. */

let t: ConversationHarness;
let rt: FakeRuntime;
let envAgent: FakeEnvAgent;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let agentId: string;

beforeAll(async () => {
  t = await startConversationHarness();
  envAgent = new FakeEnvAgent();
  await envAgent.start();
  rt = new FakeRuntime(t.h.dataDir);
  await rt.start();
  rt.endpoints = { envAgentUrl: envAgent.url, streamUrl: "http://127.0.0.1:1" };
  const crypto = t.h.app.get<CryptoService>(CRYPTO);
  env = await seedRunningDesktopEnvironment(t.h.sql, { name: "chat-env", seal: (p) => crypto.encrypt(p) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  agentId = (await t.agent({ toolKeys: ["desktop.screenshot", "desktop.mouse", "clock.now"] })).id;
  await seedDesktopAndBrowserGrants(t.h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
}, 240_000);
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (envAgent as FakeEnvAgent | undefined)?.stop();
  await (t as ConversationHarness | undefined)?.stop();
});

const openLeases = async (resourceId: string): Promise<string[]> =>
  (await t.h.sql.query<{ execution_id: string }>("SELECT execution_id FROM nexus.resource_leases WHERE resource_id = $1 AND released_at IS NULL", [resourceId])).rows.map((r) => r.execution_id);
const waitFor = async (what: string, fn: () => Promise<boolean>, ms = 20_000): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const cancelAll = async (): Promise<void> => {
  for (const r of (await t.h.sql.query<{ id: string }>("SELECT id FROM nexus.executions WHERE state NOT IN ('completed','failed','cancelled','interrupted')")).rows) await t.c.post(`/executions/${r.id}/cancel`);
  await t.h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
};
const eventsOf = async (id: string): Promise<Array<{ type: string; payload: Record<string, unknown> }>> =>
  (await t.h.sql.query<{ type: string; payload: Record<string, unknown> }>("SELECT type, payload FROM nexus.execution_events WHERE execution_id = $1 ORDER BY seq", [id])).rows;

describe("deferred leases (R7)", () => {
  it("a plain reply neither waits for nor holds an exclusive desktop that a task holds", async () => {
    await cancelAll();
    t.startRuntime();
    const task = await submit(t.c, agentId, "script:long-running hold the desktop"); // a task leases upfront and keeps them while it works
    expect(await openLeases(env.desktop.id)).toEqual([task]);
    const conv = await createConversation(t.c, agentId, "script:chat-basic hi");
    await waitForIdle(t.c, conv.conversation.id, 20_000);
    const turn = await t.c.get<ExecutionDetail>(`/executions/${conv.turn.id}`);
    expect(turn.body.state).toBe("completed");
    expect((await t.h.sql.query("SELECT 1 FROM nexus.resource_leases WHERE execution_id = $1", [conv.turn.id])).rowCount).toBe(0);
    expect((await eventsOf(conv.turn.id)).some((e) => e.type === "resource.acquired" || e.type === "execution.queued_waiting")).toBe(false);
    expect(await openLeases(env.desktop.id)).toEqual([task]); // still the task's
  });

  it("a call on the held desktop answers held/resource_in_use, suspends, and continues when the task lets go", async () => {
    await cancelAll();
    t.startRuntime();
    const task = await submit(t.c, agentId, "script:long-running hold the desktop");
    const conv = await createConversation(t.c, agentId, "script:desktop-demo use it");
    await waitFor("the call to be held", async () => (await t.h.sql.query("SELECT 1 FROM nexus.tool_invocations WHERE execution_id = $1 AND status = 'held' AND decision_reason = 'resource_in_use'", [conv.turn.id])).rowCount === 1);
    const held = (await eventsOf(conv.turn.id)).find((e) => e.type === "tool.held");
    expect(held?.payload).toEqual({ reason: "resource_in_use" });
    // suspended without a runner, still `running`; the lease is not taken
    await waitFor("the runner to let go", async () => (await t.h.sql.query("SELECT 1 FROM nexus.executions WHERE id = $1 AND runner_lease_expires_at IS NULL", [conv.turn.id])).rowCount === 1);
    expect((await t.c.get<ExecutionDetail>(`/executions/${conv.turn.id}`)).body.state).toBe("running");
    expect(await openLeases(env.desktop.id)).toEqual([task]);

    // the task ends → its leases are released → the held call is resumed and now acquires BOTH exclusive resources (all-or-nothing)
    expect((await t.c.post(`/executions/${task}/cancel`)).status).toBe(202);
    await waitFor("the turn to take the leases", async () => (await openLeases(env.desktop.id)).includes(conv.turn.id));
    expect(await openLeases(env.browser.id)).toEqual([conv.turn.id]);
    await waitFor("the screenshot to finish", async () => (await t.h.sql.query("SELECT 1 FROM nexus.tool_invocations WHERE execution_id = $1 AND tool_key = 'desktop.screenshot' AND status NOT IN ('held','requested','executing')", [conv.turn.id])).rowCount === 1);
    const shot = (await t.h.sql.query<{ status: string; error: unknown }>("SELECT status, error FROM nexus.tool_invocations WHERE execution_id = $1 AND tool_key = 'desktop.screenshot'", [conv.turn.id])).rows[0];
    // the call ran through the adapter (the fake env-agent has no screenshot endpoint, so it fails there, not at the lease)
    expect(["succeeded", "failed"], JSON.stringify(shot)).toContain(shot?.status);
    await t.c.post(`/executions/${conv.turn.id}/cancel`);
    await waitForTurnEnd(t.c, conv.turn.id);
    expect(await openLeases(env.desktop.id)).toEqual([]); // released at the turn's terminal state
  });

  it("two turns needing the same desktops never deadlock: one gets both, the other is held until the first ends", async () => {
    await cancelAll();
    t.startRuntime();
    const a = await createConversation(t.c, agentId, "script:desktop-demo first");
    await waitFor("A to hold the desktop", async () => (await openLeases(env.desktop.id)).includes(a.turn.id));
    const b = await createConversation(t.c, agentId, "script:desktop-demo second");
    await waitFor("B to be held", async () => (await t.h.sql.query("SELECT 1 FROM nexus.tool_invocations WHERE execution_id = $1 AND status = 'held'", [b.turn.id])).rowCount === 1);
    // B holds nothing at all, not even the browser that happened to be free
    expect((await t.h.sql.query("SELECT 1 FROM nexus.resource_leases WHERE execution_id = $1 AND released_at IS NULL", [b.turn.id])).rowCount).toBe(0);
    expect(await openLeases(env.browser.id)).toEqual([a.turn.id]);
    await t.c.post(`/executions/${a.turn.id}/cancel`);
    await waitFor("B to take over", async () => (await openLeases(env.desktop.id)).includes(b.turn.id));
    expect(await openLeases(env.browser.id)).toEqual([b.turn.id]);
    await t.c.post(`/executions/${b.turn.id}/cancel`);
    await waitForTurnEnd(t.c, b.turn.id);
  });

  it("past the owner's wait limit a held turn fails with RESOURCE_UNAVAILABLE", async () => {
    await cancelAll();
    t.startRuntime();
    await t.h.sql.query("UPDATE nexus.user_settings SET resource_wait_limit_s = 1");
    const task = await submit(t.c, agentId, "script:long-running hold");
    const conv = await createConversation(t.c, agentId, "script:desktop-demo wait");
    await waitFor("the call to be held", async () => (await t.h.sql.query("SELECT 1 FROM nexus.tool_invocations WHERE execution_id = $1 AND status = 'held'", [conv.turn.id])).rowCount === 1);
    await new Promise((r) => setTimeout(r, 1500));
    await t.h.app.get(LeaseSchedulerService).tick();
    const end = await waitForTurnEnd(t.c, conv.turn.id);
    expect(end).toMatchObject({ state: "failed", error: { code: "RESOURCE_UNAVAILABLE" } });
    expect((await getConversation(t.c, conv.conversation.id)).status).toBe("idle");
    await t.c.post(`/executions/${task}/cancel`);
    await t.h.sql.query("UPDATE nexus.user_settings SET resource_wait_limit_s = 600");
  });
});
