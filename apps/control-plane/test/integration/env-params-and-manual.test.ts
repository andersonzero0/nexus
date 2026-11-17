import type { Environment, ResourceSummary } from "@nexus/contracts";
import { seedResourceGrant, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { createAgent, loggedInClient, scriptedProvider } from "../helpers/scenario.js";

/** US5: editing an environment (applied on next start) and registering manual resources (FR-024, FR-030). */
let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let agentId: string;
let seq = 0;

type Seeded = Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
const newEnv = async (over: { status?: "running" | "stopped"; container?: boolean } = {}): Promise<Seeded> => {
  const crypto = h.app.get<CryptoService>(CRYPTO);
  const status = over.status ?? "stopped";
  const env = await seedRunningDesktopEnvironment(h.sql, { name: `edit-env-${String(++seq)}`, status, resourceStatus: status === "running" ? "available" : "unavailable", ...(over.container === false ? {} : { containerId: "c".repeat(64), networkId: "n".repeat(64) }), seal: (p) => crypto.encrypt(p) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: status === "running" ? "running" : "exited" });
  return env;
};
interface EnvRow { status: string; cpu_cores: string; memory_mb: number; resolution: { width: number; height: number } | null; params_pending: boolean; name: string; container_id: string | null }
const row = async (id: string): Promise<EnvRow> => {
  const r = (await h.sql.query<EnvRow>("SELECT status, cpu_cores, memory_mb, resolution, params_pending, name, container_id FROM nexus.environments WHERE id = $1", [id])).rows[0];
  if (!r) throw new Error(`environment ${id} is gone`);
  return r;
};
const waitStatus = async (id: string, want: string): Promise<void> => {
  for (let i = 0; i < 100; i++) {
    if ((await row(id)).status === want) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`environment ${id} did not reach ${want}: ${(await row(id)).status}`);
};
const callsFor = (id: string): string[] => rt.calls.filter((x) => x.includes(`/environments/${id}`) && !x.endsWith("/status")).map((x) => x.replace(`/environments/${id}`, ""));

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  agentId = (await createAgent(c, await scriptedProvider(c), { toolKeys: ["fs.read", "fs.write", "terminal.exec", "clock.now"] })).id;
}, 120_000);
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

describe("PATCH /environments/:id", () => {
  it("renames at once, rejects duplicates, unknown fields and values outside the template's bounds", async () => {
    const a = await newEnv();
    const b = await newEnv();
    const ok = await c.patch<Environment>(`/environments/${a.id}`, { name: "renamed" });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ name: "renamed", paramsPending: false });
    expect((await row(a.id)).name).toBe("renamed");
    const dup = await c.patch(`/environments/${b.id}`, { name: "renamed" });
    expect(dup.status).toBe(409);
    for (const body of [{ cpuCores: 99 }, { cpuCores: 0.1 }, { memoryMb: 512 }, { memoryMb: 99999 }, { resolution: { width: 800, height: 600 } }, { color: "red" }, { name: "" }]) {
      expect((await c.patch(`/environments/${b.id}`, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await row(b.id)).params_pending).toBe(false);
    expect((await c.patch(`/environments/${b.id}`, {})).status).toBe(200);
    expect((await c.patch(`/environments/00000000-0000-4000-8000-000000000000`, { name: "x" })).status).toBe(404);
  });

  it("CPU/memory/resolution are stored and applied on the NEXT start (the container is replaced then, not before)", async () => {
    const env = await newEnv();
    const r = await c.patch<Environment>(`/environments/${env.id}`, { cpuCores: 3, memoryMb: 6144, resolution: { width: 1920, height: 1080 } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ cpuCores: 3, memoryMb: 6144, resolution: { width: 1920, height: 1080 }, paramsPending: true, status: "stopped" });
    expect(callsFor(env.id)).toEqual([]); // nothing happened to the container yet

    expect((await c.post(`/environments/${env.id}/start`)).status).toBe(202);
    await waitStatus(env.id, "running");
    expect(callsFor(env.id)).toEqual(["POST /recreate", "POST /start"]);
    expect(rt.envs.get(env.id)?.params).toMatchObject({ cpuCores: 3, memoryMb: 6144, resolution: { width: 1920, height: 1080 } });
    expect((await row(env.id)).params_pending).toBe(false);
    expect((await c.get<Environment>(`/environments/${env.id}`)).body.paramsPending).toBe(false);
    // a further start/stop cycle does not recreate again
    rt.calls.length = 0;
    await c.post(`/environments/${env.id}/stop`);
    await waitStatus(env.id, "stopped");
    await c.post(`/environments/${env.id}/start`);
    await waitStatus(env.id, "running");
    expect(callsFor(env.id)).toEqual(["POST /stop", "POST /start"]);
  });

  it("restarting a RUNNING environment with pending changes stops, replaces the container and starts it", async () => {
    const env = await newEnv({ status: "running" });
    expect((await c.patch<Environment>(`/environments/${env.id}`, { memoryMb: 8192 })).body).toMatchObject({ paramsPending: true, status: "running" });
    expect(callsFor(env.id)).toEqual([]);
    expect((await c.post(`/environments/${env.id}/restart`)).status).toBe(202);
    await waitStatus(env.id, "running");
    expect(callsFor(env.id)).toEqual(["POST /stop", "POST /recreate", "POST /start"]);
    expect((await row(env.id)).params_pending).toBe(false);
    expect((await row(env.id)).memory_mb).toBe(8192);
  });

  it("a replacement that cannot be afforded fails the start with the reason; the parameters stay pending", async () => {
    const env = await newEnv();
    await c.patch(`/environments/${env.id}`, { cpuCores: 8 });
    rt.behavior.capacityShort = true;
    try {
      expect((await c.post(`/environments/${env.id}/start`)).status).toBe(202);
      await waitStatus(env.id, "failed");
      const d = (await c.get<Environment>(`/environments/${env.id}`)).body;
      expect(d.statusReason).toMatch(/Not enough capacity/);
      expect(d.paramsPending).toBe(true);
    } finally {
      rt.behavior.capacityShort = false;
    }
    await c.post(`/environments/${env.id}/start`);
    await waitStatus(env.id, "running");
    expect((await row(env.id)).params_pending).toBe(false);
  });

  it("an environment that has no container yet simply uses the new values at creation", async () => {
    const env = await newEnv({ container: false });
    expect((await c.patch<Environment>(`/environments/${env.id}`, { cpuCores: 4 })).body).toMatchObject({ cpuCores: 4, paramsPending: false });
  });

  it("is refused while the environment is changing state", async () => {
    const env = await newEnv();
    await h.sql.query("UPDATE nexus.environments SET status = 'starting' WHERE id = $1", [env.id]);
    expect((await c.patch(`/environments/${env.id}`, { name: "nope" })).status).toBe(409);
  });
});

describe("manual resources (T207)", () => {
  it("registers a terminal / filesystem bound to one of the user's environments", async () => {
    const env = await newEnv({ status: "running" });
    const t = await c.post<ResourceSummary>("/resources", { type: "terminal", name: "Build shell", config: { environmentId: env.id } });
    expect(t.status).toBe(201);
    expect(t.body).toMatchObject({ type: "terminal", originKind: "manual", originId: env.id, name: "Build shell", status: "available", exclusive: false, capabilities: ["terminal.exec"], agentCount: 0 });
    const f = await c.post<ResourceSummary>("/resources", { type: "filesystem", name: "Read-only files", capabilities: ["fs.read"], config: { environmentId: env.id } });
    expect(f.body.capabilities).toEqual(["fs.read"]);
    expect((await c.get<ResourceSummary[]>("/resources?originKind=manual")).body.map((r) => r.id)).toEqual(expect.arrayContaining([t.body.id, f.body.id]));
    expect((await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'resource.registered' AND target_id = $1", [t.body.id])).rowCount).toBe(1);
    // bound to a stopped environment it starts unavailable
    const stopped = await newEnv();
    expect((await c.post<ResourceSummary>("/resources", { type: "terminal", name: "Idle shell", config: { environmentId: stopped.id } })).body.status).toBe("unavailable");
  });

  it("validates type, environment and capabilities", async () => {
    const env = await newEnv({ status: "running" });
    const bad: Array<[string, Record<string, unknown>]> = [
      ["desktop is exclusive and only comes with an environment", { type: "desktop", name: "x", config: { environmentId: env.id } }],
      ["browser likewise", { type: "browser", name: "x", config: { environmentId: env.id } }],
      ["host types have their own flow", { type: "host_terminal", name: "x", config: { environmentId: env.id } }],
      ["missing environment", { type: "terminal", name: "x" }],
      ["not a uuid", { type: "terminal", name: "x", config: { environmentId: "nope" } }],
      ["unknown environment", { type: "terminal", name: "x", config: { environmentId: "00000000-0000-4000-8000-000000000000" } }],
      ["capability of another type", { type: "terminal", name: "x", capabilities: ["fs.read"], config: { environmentId: env.id } }],
      ["no capabilities", { type: "terminal", name: "x", capabilities: [], config: { environmentId: env.id } }],
      ["empty name", { type: "terminal", name: " ", config: { environmentId: env.id } }],
      ["unknown field", { type: "terminal", name: "x", status: "available", config: { environmentId: env.id } }],
    ];
    for (const [why, body] of bad) expect((await c.post("/resources", body)).status, why).toBeGreaterThanOrEqual(400);
    for (const [why, body] of bad) expect([400, 422], why).toContain((await c.post("/resources", body)).status);
  });

  it("PATCH renames; only a manual resource can be rebound; an environment's own resource cannot be reconfigured", async () => {
    const a = await newEnv({ status: "running" });
    const b = await newEnv();
    const t = (await c.post<ResourceSummary>("/resources", { type: "terminal", name: "Shell", config: { environmentId: a.id } })).body;
    const renamed = await c.patch<ResourceSummary>(`/resources/${t.id}`, { name: "Renamed shell" });
    expect(renamed.body.name).toBe("Renamed shell");
    const moved = await c.patch<ResourceSummary>(`/resources/${t.id}`, { config: { environmentId: b.id } });
    expect(moved.body).toMatchObject({ originId: b.id, status: "unavailable" });
    expect((await c.patch(`/resources/${t.id}`, { config: { environmentId: "00000000-0000-4000-8000-000000000000" } })).status).toBe(400);
    // an environment's own resource: renaming is fine, reconfiguring is not
    expect((await c.patch(`/resources/${a.desktop.id}`, { name: "Main screen" })).status).toBe(200);
    expect((await c.patch(`/resources/${a.desktop.id}`, { config: { environmentId: b.id } })).status).toBe(422);
    expect((await c.patch(`/resources/${t.id}`, { extra: 1 })).status).toBe(400);
    expect((await c.patch(`/resources/00000000-0000-4000-8000-000000000000`, { name: "x" })).status).toBe(404);
  });

  it("DELETE removes a manual resource, revokes its grants and lists the agents that lost access", async () => {
    const env = await newEnv({ status: "running" });
    const t = (await c.post<ResourceSummary>("/resources", { type: "terminal", name: "Shell", config: { environmentId: env.id } })).body;
    await seedResourceGrant(h.sql, { ownerId: env.ownerId, agentId, resourceId: t.id, capabilities: ["terminal.exec"] });
    const r = await c.delete<{ agentsLosingAccess: Array<{ id: string }> }>(`/resources/${t.id}`);
    expect(r.status).toBe(200);
    expect(r.body.agentsLosingAccess.map((a) => a.id)).toEqual([agentId]);
    expect((await c.get(`/resources/${t.id}`)).status).toBe(404);
    expect((await h.sql.query("SELECT revoked_at FROM nexus.permission_grants WHERE resource_id = $1", [t.id])).rows.every((g: { revoked_at: Date | null }) => g.revoked_at !== null)).toBe(true);
    expect((await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'resource.deleted' AND target_id = $1", [t.id])).rowCount).toBe(1);
    // the environment and its other resources are untouched
    expect((await h.sql.query("SELECT 1 FROM nexus.resources WHERE origin_id = $1 AND deleted_at IS NULL", [env.id])).rowCount).toBe(2); // desktop + browser
    expect((await c.delete(`/resources/${t.id}`)).status).toBe(404);
  });

  it("DELETE refuses an environment's own resources (they go with the environment)", async () => {
    const env = await newEnv({ status: "running" });
    expect((await c.delete(`/resources/${env.desktop.id}`)).status).toBe(422);
    expect((await h.sql.query("SELECT 1 FROM nexus.resources WHERE id = $1 AND deleted_at IS NULL", [env.desktop.id])).rowCount).toBe(1);
  });

  it("DELETE needs the confirmation while an execution has the resource in scope", async () => {
    const env = await newEnv({ status: "running" });
    const shellAgent = (await createAgent(c, await scriptedProvider(c, "shell-provider"), { toolKeys: ["terminal.exec", "clock.now"] })).id;
    const t = (await c.post<ResourceSummary>("/resources", { type: "terminal", name: "Busy shell", config: { environmentId: env.id } })).body;
    await seedResourceGrant(h.sql, { ownerId: env.ownerId, agentId: shellAgent, resourceId: t.id, capabilities: ["terminal.exec"] });
    // a live execution with the manual terminal in scope (no worker picks it up: it stays live)
    const submit = await c.post<{ executionId: string }>(`/agents/${shellAgent}/executions`, { task: "use the shell", resourceScope: [t.id] });
    expect(submit.status).toBe(202);
    const ask = await c.delete<{ code: string; context: { confirmToken: string; affected: { executions: Array<{ id: string }> } } }>(`/resources/${t.id}`);
    expect(ask.status).toBe(409);
    expect(ask.body.code).toBe("CONFIRMATION_REQUIRED");
    expect(ask.body.context.affected.executions.map((e) => e.id)).toEqual([submit.body.executionId]);
    expect((await c.get(`/resources/${t.id}`)).status).toBe(200);
    expect((await c.delete(`/resources/${t.id}?confirmToken=${encodeURIComponent(ask.body.context.confirmToken)}`)).status).toBe(200);
    const told = (await h.sql.query<{ payload: { reason: string } }>("SELECT payload FROM nexus.execution_events WHERE execution_id = $1 AND type = 'resource.unavailable'", [submit.body.executionId])).rows;
    expect(told.map((e) => e.payload.reason)).toEqual(["The resource was deleted"]);
  });
});
