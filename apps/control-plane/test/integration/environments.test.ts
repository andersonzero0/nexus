import type { Environment, EnvironmentDetail, EnvironmentTemplate, ResourceDetail, ResourceSummary } from "@nexus/contracts";
import { TestWsClient, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { loggedInClient } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let template: EnvironmentTemplate;
let seq = 0;

const poll = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, what: string, timeoutMs = 8000): Promise<T> => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}; last: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 40));
  }
};
const detail = async (id: string): Promise<EnvironmentDetail> => (await c.get<EnvironmentDetail>(`/environments/${id}`)).body;
const waitStatus = (id: string, status: string): Promise<EnvironmentDetail> => poll(() => detail(id), (d) => d.status === status, `environment ${id} to be ${status}`);
const create = async (over: Record<string, unknown> = {}): Promise<{ status: number; body: Environment }> => {
  const r = await c.post<Environment>("/environments", { name: `env-${String(++seq)}`, templateId: template.id, cpuCores: 2, memoryMb: 4096, ...over });
  return { status: r.status, body: r.body };
};

beforeAll(async () => {
  h = await startHarness();
  c = await loggedInClient(h);
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  template = (await c.get<EnvironmentTemplate[]>("/environment-templates")).body[0] as EnvironmentTemplate;
});
afterAll(async () => {
  await rt.stop();
  await (h as Harness | undefined)?.stop();
});

describe("templates", () => {
  it("lists the linux-desktop template and reflects the runtime's image state", () => {
    expect(template.key).toBe("linux-desktop");
    expect(template.imageStatus).toBe("missing");
    expect(template.manifest.params.cpuCores.max).toBe(8);
  });

  it("prepare answers 202 'building' and runtime image_progress events settle the row", async () => {
    const r = await c.post<EnvironmentTemplate>(`/environment-templates/${template.id}/prepare`);
    expect(r.status).toBe(202);
    expect(r.body.imageStatus).toBe("building");
    rt.images.set("linux-desktop", { status: "ready", digest: "sha256:" + "a".repeat(64) });
        rt.emit({ environmentId: null, kind: "image_progress", detail: { templateKey: "linux-desktop", status: "ready", digest: "sha256:" + "a".repeat(64) } });
    const got = await poll(async () => (await c.get<EnvironmentTemplate[]>("/environment-templates")).body[0] as EnvironmentTemplate, (t) => t.imageStatus === "ready", "image ready");
    expect(got.imageError).toBeNull();
    expect((await c.post(`/environment-templates/00000000-0000-4000-8000-000000000000/prepare`)).status).toBe(404);
  });
});

describe("create → running → stop → start", () => {
  it("creates in `creating`, provisions in the background and registers exclusive desktop+browser resources", async () => {
    const r = await create({ resolution: { width: 1280, height: 720 } });
    expect(r.status).toBe(202);
    expect(r.body.status).toBe("creating");
    expect(JSON.stringify(r.body)).not.toMatch(/ciphertext|token|password/i);

    const d = await waitStatus(r.body.id, "running");
    expect(d.resources.map((x) => x.type).sort()).toEqual(["browser", "desktop", "filesystem", "terminal"]);
    expect(d.utilization).toMatchObject({ cpuPercent: 3.5 });

    const list = (await c.get<ResourceSummary[]>("/resources")).body.filter((x) => x.originId === r.body.id);
    expect(list).toHaveLength(4);
    expect(list.every((x) => x.status === "available" && x.originKind === "environment" && x.agentCount === 0)).toBe(true);
    // desktop and browser share one screen (exclusive); the terminal and the files can be used side by side
    expect(Object.fromEntries(list.map((x) => [x.type, x.exclusive]))).toEqual({ desktop: true, browser: true, terminal: false, filesystem: false });
    const desk = list.find((x) => x.type === "desktop") as ResourceSummary;
    expect(desk.capabilities).toEqual(["desktop.view", "desktop.input"]);
    const rd = (await c.get<ResourceDetail>(`/resources/${desk.id}`)).body;
    expect(rd).toMatchObject({ id: desk.id, agents: [], heldByUser: false });
    expect((await c.get<ResourceSummary[]>("/resources?type=browser&status=available")).body.every((x) => x.type === "browser")).toBe(true);
    expect((await c.get("/resources/not-a-uuid")).status).toBe(400);

    // stop: resources become unavailable but keep their identity (grants are retained), start brings them back
    expect((await c.post<Environment>(`/environments/${r.body.id}/stop`)).status).toBe(202);
    await waitStatus(r.body.id, "stopped");
    const afterStop = (await c.get<ResourceSummary[]>("/resources")).body.filter((x) => x.originId === r.body.id);
    expect(afterStop.map((x) => x.status)).toEqual(["unavailable", "unavailable", "unavailable", "unavailable"]);
    expect((await c.post(`/environments/${r.body.id}/stop`)).status).toBe(409);

    expect((await c.post<Environment>(`/environments/${r.body.id}/start`)).status).toBe(202);
    await waitStatus(r.body.id, "running");
    const afterStart = (await c.get<ResourceSummary[]>("/resources")).body.filter((x) => x.originId === r.body.id);
    expect(afterStart.map((x) => x.id).sort()).toEqual(list.map((x) => x.id).sort());
    expect(afterStart.every((x) => x.status === "available")).toBe(true);
    expect((await c.post(`/environments/${r.body.id}/start`)).status).toBe(409);
  });

  it("startNow=false leaves a created, stopped environment with no resources until its first start", async () => {
    const r = await create({ startNow: false });
    await waitStatus(r.body.id, "stopped");
    expect((await c.get<ResourceSummary[]>("/resources")).body.filter((x) => x.originId === r.body.id)).toHaveLength(0);
    await c.post(`/environments/${r.body.id}/start`);
    const d = await waitStatus(r.body.id, "running");
    expect(d.resources).toHaveLength(4);
  });
});

describe("failures", () => {
  it("capacity failure → failed with a reason and NO resources (US5-AS5); a later start can recover", async () => {
    rt.behavior.capacityShort = true;
    const r = await create({ memoryMb: 8192 });
    const d = await waitStatus(r.body.id, "failed");
    rt.behavior.capacityShort = false;
    expect(d.statusReason).toMatch(/Not enough capacity: needs 2 CPU \/ 8192 MB, available 1 CPU \/ 512 MB/);
    expect(d.resources).toEqual([]);
    expect((await c.get<ResourceSummary[]>("/resources")).body.filter((x) => x.originId === r.body.id)).toHaveLength(0);

    await c.post(`/environments/${r.body.id}/start`);
    expect((await waitStatus(r.body.id, "running")).resources).toHaveLength(4);
  });

  it("a start whose env-agent never becomes healthy ends `failed` with the reason", async () => {
    rt.behavior.startFails = true;
    const r = await create();
    const d = await waitStatus(r.body.id, "failed");
    rt.behavior.startFails = false;
    expect(d.statusReason).toContain("HEALTH_TIMEOUT");
    expect(d.resources).toEqual([]);
  });

  it("a container death event moves a running environment to failed and its resources to unavailable", async () => {
    const r = await create();
    await waitStatus(r.body.id, "running");
    rt.emit({ environmentId: r.body.id, kind: "oom" });
    const d = await waitStatus(r.body.id, "failed");
    expect(d.statusReason).toMatch(/out of memory/);
    expect((await c.get<ResourceSummary[]>("/resources")).body.filter((x) => x.originId === r.body.id).every((x) => x.status === "unavailable")).toBe(true);
    // a stale event for an environment that is no longer running changes nothing
    rt.emit({ environmentId: r.body.id, kind: "died" });
    expect((await detail(r.body.id)).statusReason).toMatch(/out of memory/);
  });
});

describe("validation, isolation of secrets, logs", () => {
  it("rejects parameters outside the template bounds and duplicate names", async () => {
    for (const over of [{ cpuCores: 0.5 }, { cpuCores: 99 }, { memoryMb: 512 }, { memoryMb: 999_999 }, { resolution: { width: 800, height: 600 } }]) {
      const r = await c.post("/environments", { name: `bad-${String(++seq)}`, templateId: template.id, cpuCores: 2, memoryMb: 4096, ...over });
      expect(r.status, JSON.stringify(over)).toBe(400);
    }
    expect((await c.post("/environments", { name: "", templateId: template.id, cpuCores: 2, memoryMb: 4096 })).status).toBe(400);
    expect((await c.post("/environments", { name: "x", templateId: template.id, cpuCores: 2, memoryMb: 4096, extra: 1 })).status).toBe(400);
    expect((await c.post("/environments", { name: "x", templateId: "00000000-0000-4000-8000-000000000000", cpuCores: 2, memoryMb: 4096 })).status).toBe(404);
    const a = await create({ name: "dup-name" });
    expect(a.status).toBe(202);
    expect((await create({ name: "dup-name" })).status).toBe(409);
  });

  it("stores the three secrets encrypted and redacts them from logs; they never appear in any response", async () => {
    const r = await create({ name: "secrets-env" });
    await waitStatus(r.body.id, "running");
    const row = (await h.sql.query<{ a: Buffer; b: Buffer; c: Buffer }>("SELECT env_agent_token_ciphertext a, stream_password_ciphertext b, stream_master_token_ciphertext c FROM nexus.environments WHERE id = $1", [r.body.id])).rows[0];
    const sent = rt.envs.get(r.body.id)?.secrets;
    expect(sent?.envAgentToken.length).toBeGreaterThanOrEqual(16);
    for (const [ct, plain] of [[row?.a, sent?.envAgentToken], [row?.b, sent?.streamPassword], [row?.c, sent?.streamMasterToken]] as const) {
      expect(ct?.includes(Buffer.from(plain ?? "?"))).toBe(false);
    }
    const logs = (await c.get<{ lines: string[] }>(`/environments/${r.body.id}/logs?tail=50`)).body.lines.join("\n");
    expect(logs).toContain("ready");
    expect(logs).not.toContain(sent?.envAgentToken);
    expect(logs).not.toContain(sent?.streamPassword);
    const everything = JSON.stringify([(await c.get("/environments")).body, await detail(r.body.id)]);
    expect(everything).not.toContain(sent?.envAgentToken);
    expect((await c.get(`/environments/${r.body.id}/logs?tail=0`)).status).toBe(400);
  });

  it("requires a session for every route", async () => {
    const anon = h.client();
    for (const p of ["/environment-templates", "/environments", "/resources"]) expect((await anon.get(p)).status, p).toBe(401);
  });
});

describe("realtime topics (T155)", () => {
  it("environments and resources subscribers get snapshots, then status, image and resource deltas", async () => {
    const ws = new TestWsClient(`ws://127.0.0.1:${String(h.config.port)}/api/ws`, { cookie: c.sessionCookie ?? "", origin: h.origin });
    await ws.opened;
    ws.send({ op: "subscribe", id: "e", topic: "environments" });
    ws.send({ op: "subscribe", id: "r", topic: "resources" });
    const envSnap = await ws.waitFor((f) => f["op"] === "subscribed" && f["id"] === "e");
    const resSnap = await ws.waitFor((f) => f["op"] === "subscribed" && f["id"] === "r");
    expect((envSnap["snapshot"] as { templates: unknown[] }).templates.length).toBeGreaterThan(0);
    expect(Array.isArray((resSnap["snapshot"] as { items: unknown[] }).items)).toBe(true);

    const created = await create();
    const running = await ws.waitFor((f) => f["topic"] === "environments" && (f["event"] as { type?: string; environment?: { id: string; status: string } } | undefined)?.type === "environment.changed" && (f["event"] as { environment: { id: string; status: string } }).environment.id === created.body.id && (f["event"] as { environment: { status: string } }).environment.status === "running");
    expect((running["event"] as { environment: { resourceCount: number } }).environment.resourceCount).toBe(4);
    const changed = await ws.waitFor((f) => f["topic"] === "resources" && (f["event"] as { resource?: { originId: string; status: string } } | undefined)?.resource?.originId === created.body.id);
    expect((changed["event"] as { type: string }).type).toBe("resource.changed");

    // image progress reaches environment subscribers
    rt.emit({ environmentId: null, kind: "image_progress", detail: { templateKey: "linux-desktop", status: "building", line: "step 3/9" } });
    const progress = await ws.waitFor((f) => (f["event"] as { type?: string } | undefined)?.type === "template.image_progress");
    expect(progress["event"]).toMatchObject({ templateKey: "linux-desktop", imageStatus: "building", line: "step 3/9" });

    // stopping flips the resources to unavailable on the wire
    await c.post(`/environments/${created.body.id}/stop`);
    await ws.waitFor((f) => f["topic"] === "resources" && (f["event"] as { resource?: { originId: string; status: string } } | undefined)?.resource?.originId === created.body.id && (f["event"] as { resource: { status: string } }).resource.status === "unavailable");
    ws.close();
  });
});
