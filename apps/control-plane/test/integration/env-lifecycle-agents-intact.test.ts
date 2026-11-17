import type { AgentAccess } from "@nexus/contracts";
import { seedDesktopAndBrowserGrants, seedResourceGrant, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { createAgent, loggedInClient, scriptedProvider } from "../helpers/scenario.js";

/**
 * T197 / SC-014: stopping or deleting environments leaves 100% of agents and non-environment configuration intact.
 * "Intact" is checked byte for byte: every row of the agent, tool-assignment, provider and settings tables is
 * snapshotted before and compared after. Delete removes the environment's resources, revokes the grants on them and
 * names the agents that lost access.
 */
let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let agents: Array<{ id: string; name: string }>;
let seq = 0;

type Seeded = Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
const newEnv = async (): Promise<Seeded> => {
  const env = await seedRunningDesktopEnvironment(h.sql, { name: `intact-env-${String(++seq)}`, includeM2: true, containerId: "c".repeat(64), networkId: "n".repeat(64) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  return env;
};
const grantAll = async (env: Seeded, agentId: string): Promise<void> => {
  await seedDesktopAndBrowserGrants(h.sql, { ownerId: env.ownerId, agentId, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
};
/** Everything that is NOT the environment: agents, their tools, provider credentials, settings. */
const snapshot = async (): Promise<string> => {
  const out: Record<string, unknown> = {};
  for (const t of ["agents", "agent_tool_assignments", "provider_credentials", "user_settings"]) {
    const r = await h.sql.query(`SELECT * FROM nexus.${t} ORDER BY 1, 2`);
    out[t] = r.rows;
  }
  return JSON.stringify(out);
};
const waitFor = async (what: string, fn: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const envStatus = async (id: string): Promise<string> => (await h.sql.query<{ status: string }>("SELECT status FROM nexus.environments WHERE id = $1", [id])).rows[0]?.status ?? "gone";

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" });
  c = await loggedInClient(h);
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  const provider = await scriptedProvider(c);
  agents = [];
  for (const name of ["Alpha", "Beta", "Gamma"]) agents.push(await createAgent(c, provider, { name, toolKeys: ["desktop.screenshot", "desktop.mouse", "fs.read", "fs.write", "clock.now"] }));
}, 120_000);
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

describe("stop and start", () => {
  it("leave every agent, its tools, the providers and the grants untouched", async () => {
    const env = await newEnv();
    await grantAll(env, agents[0]?.id ?? "");
    await grantAll(env, agents[1]?.id ?? "");
    const before = await snapshot();
    const grantsBefore = (await h.sql.query("SELECT id, revoked_at FROM nexus.permission_grants WHERE resource_id = $1 ORDER BY id", [env.desktop.id])).rows;

    expect((await c.post(`/environments/${env.id}/stop`)).status).toBe(202);
    await waitFor("stopped", async () => (await envStatus(env.id)) === "stopped");
    expect(await snapshot()).toBe(before);
    // resources are unavailable, grants retained
    expect((await h.sql.query<{ status: string }>("SELECT status FROM nexus.resources WHERE origin_id = $1", [env.id])).rows.every((r) => r.status === "unavailable")).toBe(true);
    expect((await h.sql.query("SELECT id, revoked_at FROM nexus.permission_grants WHERE resource_id = $1 ORDER BY id", [env.desktop.id])).rows).toEqual(grantsBefore);
    const access = (await c.get<AgentAccess>(`/agents/${agents[0]?.id ?? ""}/access`)).body;
    expect(access.resources.map((r) => r.resource.id).sort()).toEqual([env.desktop.id, env.browser.id].sort());

    expect((await c.post(`/environments/${env.id}/start`)).status).toBe(202);
    await waitFor("running", async () => (await envStatus(env.id)) === "running");
    expect(await snapshot()).toBe(before);
    expect((await h.sql.query<{ status: string }>("SELECT status FROM nexus.resources WHERE origin_id = $1", [env.id])).rows.every((r) => r.status === "available")).toBe(true);
  });
});

describe("delete", () => {
  it("removes the environment, its resources and the grants on them; the agents stay exactly as they were", async () => {
    const env = await newEnv();
    const other = await newEnv();
    await grantAll(env, agents[0]?.id ?? "");
    await grantAll(env, agents[1]?.id ?? "");
    await grantAll(other, agents[0]?.id ?? ""); // a different environment: must survive
    await seedResourceGrant(h.sql, { ownerId: env.ownerId, agentId: agents[1]?.id ?? "", resourceId: env.resources.find((r) => r.type === "filesystem")?.id ?? "", capabilities: ["fs.read"] });
    const before = await snapshot();
    const envResourceIds = env.resources.map((r) => r.id);
    const otherGrantsBefore = (await h.sql.query("SELECT id, revoked_at FROM nexus.permission_grants WHERE resource_id = ANY($1) ORDER BY id", [other.resources.map((r) => r.id)])).rows;

    const r = await c.delete<{ agentsLosingAccess: Array<{ id: string; name: string }> }>(`/environments/${env.id}`);
    expect(r.status).toBe(202);
    expect(r.body.agentsLosingAccess.map((a) => a.name).sort()).toEqual(["Alpha", "Beta"]);
    await waitFor("environment removed", async () => (await envStatus(env.id)) === "gone");

    // agents and all non-environment configuration: identical
    expect(await snapshot()).toBe(before);
    for (const a of agents) expect((await c.get(`/agents/${a.id}`)).status).toBe(200);
    expect((await c.get<Array<{ id: string }>>("/agents")).body.map((a) => a.id).sort()).toEqual(agents.map((a) => a.id).sort());

    // the environment's resources are gone from the registry, their grants are revoked (history kept), nothing else changed
    const listed = (await c.get<Array<{ id: string }>>("/resources")).body.map((x) => x.id);
    for (const id of envResourceIds) expect(listed).not.toContain(id);
    expect((await c.get(`/resources/${env.desktop.id}`)).status).toBe(404);
    const grants = (await h.sql.query<{ revoked_at: Date | null; revoked_by: string | null }>("SELECT revoked_at, revoked_by FROM nexus.permission_grants WHERE resource_id = ANY($1)", [envResourceIds])).rows;
    expect(grants).toHaveLength(5);
    expect(grants.every((g) => g.revoked_at !== null && g.revoked_by === "user")).toBe(true);
    expect((await h.sql.query("SELECT id, revoked_at FROM nexus.permission_grants WHERE resource_id = ANY($1) ORDER BY id", [other.resources.map((x) => x.id)])).rows).toEqual(otherGrantsBefore);
    const accessOf = async (agent: number): Promise<string[]> => (await c.get<AgentAccess>(`/agents/${agents[agent]?.id ?? ""}/access`)).body.resources.map((x) => x.resource.id);
    for (const id of envResourceIds) expect(await accessOf(1)).not.toContain(id);
    for (const id of envResourceIds) expect(await accessOf(0)).not.toContain(id);
    expect(await accessOf(0)).toEqual(expect.arrayContaining([other.desktop.id, other.browser.id]));

    // the runtime was asked to remove container, network and volume; the removal is audited with the agents that lost access
    expect(rt.calls).toContain(`DELETE /environments/${env.id}`);
    const audit = (await h.sql.query<{ details: { agentsLosingAccess: string[] } }>("SELECT details FROM nexus.audit_records WHERE action = 'environment.deleted' AND target_id = $1", [env.id])).rows;
    expect(audit).toHaveLength(1);
    expect([...(audit[0]?.details.agentsLosingAccess ?? [])].sort()).toEqual([agents[0]?.id ?? "", agents[1]?.id ?? ""].sort());
    expect((await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'grant.revoked' AND details->>'environmentId' = $1", [env.id])).rowCount).toBe(5);
  });

  it("a stopped or failed environment can be deleted; an agent that never had access is not listed", async () => {
    for (const state of ["stopped", "failed"]) {
      const env = await newEnv();
      await h.sql.query("UPDATE nexus.environments SET status = $2 WHERE id = $1", [env.id, state]);
      await h.sql.query("UPDATE nexus.resources SET status = 'unavailable' WHERE origin_id = $1", [env.id]);
      await grantAll(env, agents[2]?.id ?? "");
      const r = await c.delete<{ agentsLosingAccess: Array<{ name: string }> }>(`/environments/${env.id}`);
      expect(r.status).toBe(202);
      expect(r.body.agentsLosingAccess.map((a) => a.name)).toEqual(["Gamma"]);
      await waitFor("gone", async () => (await envStatus(env.id)) === "gone");
    }
  });

  it("an environment nobody has access to deletes with an empty list", async () => {
    const env = await newEnv();
    const r = await c.delete<{ agentsLosingAccess: unknown[] }>(`/environments/${env.id}`);
    expect(r.status).toBe(202);
    expect(r.body.agentsLosingAccess).toEqual([]);
  });

  it("when the runtime is down the environment stays `deleting` with the reason, and finishes once it is back", async () => {
    const env = await newEnv();
    await rt.stop();
    const r = await c.delete(`/environments/${env.id}`);
    expect(r.status).toBe(202);
    await waitFor("pending reason", async () => ((await h.sql.query<{ status_reason: string | null }>("SELECT status_reason FROM nexus.environments WHERE id = $1", [env.id])).rows[0]?.status_reason ?? "").startsWith("Removal is pending"));
    expect(await envStatus(env.id)).toBe("deleting");
    // resources are already gone for everybody; only the container removal is outstanding
    expect((await h.sql.query("SELECT 1 FROM nexus.resources WHERE origin_id = $1 AND deleted_at IS NULL", [env.id])).rowCount).toBe(0);
    rt = new FakeRuntime(h.dataDir);
    await rt.start();
    rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "exited" });
    await waitFor("removed after reconnect", async () => (await envStatus(env.id)) === "gone");
  }, 60_000);
});

describe("manual resources follow their environment", () => {
  it("a manual terminal bound to an environment becomes unavailable on stop and is deleted with it", async () => {
    const env = await newEnv();
    const created = await c.post<{ id: string; status: string; originKind: string }>("/resources", { type: "terminal", name: "Extra shell", config: { environmentId: env.id } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ originKind: "manual", status: "available" });
    await c.post(`/environments/${env.id}/stop`);
    await waitFor("stopped", async () => (await envStatus(env.id)) === "stopped");
    expect((await c.get<{ status: string }>(`/resources/${created.body.id}`)).body.status).toBe("unavailable");
    expect((await c.delete(`/environments/${env.id}`)).status).toBe(202);
    await waitFor("gone", async () => (await envStatus(env.id)) === "gone");
    expect((await c.get(`/resources/${created.body.id}`)).status).toBe(404);
  });
});
