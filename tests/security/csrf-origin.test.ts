import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWsClient } from "@nexus/testkit";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";

let h: Harness;
const PASS = "correct horse battery staple";

beforeAll(async () => {
  h = await startHarness();
  const setup = await h.client().post("/auth/setup", { passphrase: PASS });
  expect(setup.status).toBe(204);
});
afterAll(async () => {
  await h.stop();
});

/** Raw request so we can control Host exactly (fetch/undici manages it). */
function raw(method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: h.config.port, path: `/api${path}`, method, headers }, (res) => {
      let data = "";
      res.on("data", (c: Buffer) => { data += c.toString(); });
      res.on("end", () => { resolve({ status: res.statusCode ?? 0, body: data }); });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/** Every route group that exists today. New modules MUST add their routes here. */
const MUTATING = [
  ["POST", "/auth/login", { passphrase: PASS }],
  ["POST", "/auth/logout", undefined],
  ["PATCH", "/settings", { retention_visual_days: 5 }],
  // US5: every lifecycle and registry mutation must be CSRF/Origin-guarded too
  ["POST", "/environments/00000000-0000-4000-8000-000000000001/stop", undefined],
  ["POST", "/environments/00000000-0000-4000-8000-000000000001/restart", undefined],
  ["PATCH", "/environments/00000000-0000-4000-8000-000000000001", { name: "x" }],
  ["DELETE", "/environments/00000000-0000-4000-8000-000000000001", undefined],
  ["POST", "/resources", { type: "terminal", name: "x", config: {} }],
  ["PATCH", "/resources/00000000-0000-4000-8000-000000000001", { name: "x" }],
  ["DELETE", "/resources/00000000-0000-4000-8000-000000000001", undefined],
  // M2: environments (remaining lifecycle), templates, take-control, live stream
  ["POST", "/environments", { name: "x" }],
  ["POST", "/environments/00000000-0000-4000-8000-000000000001/start", undefined],
  ["POST", "/environment-templates/00000000-0000-4000-8000-000000000001/prepare", undefined],
  ["POST", "/resources/00000000-0000-4000-8000-000000000001/control", undefined],
  ["DELETE", "/resources/00000000-0000-4000-8000-000000000001/control", undefined],
  ["POST", "/environments/00000000-0000-4000-8000-000000000001/stream/session", undefined],
  // M2: providers, agents, grants, executions, approvals, memory
  ["POST", "/providers", { kind: "anthropic", name: "x", apiKey: "k" }],
  ["PATCH", "/providers/00000000-0000-4000-8000-000000000001", { name: "x" }],
  ["DELETE", "/providers/00000000-0000-4000-8000-000000000001", undefined],
  ["POST", "/providers/00000000-0000-4000-8000-000000000001/verify", undefined],
  ["PATCH", "/providers/00000000-0000-4000-8000-000000000001/models/m/pricing", { inputPerMTok: 1, outputPerMTok: 1 }],
  ["POST", "/agents", { name: "x" }],
  ["PATCH", "/agents/00000000-0000-4000-8000-000000000001", { name: "x" }],
  ["POST", "/agents/00000000-0000-4000-8000-000000000001/enable", undefined],
  ["POST", "/agents/00000000-0000-4000-8000-000000000001/disable", undefined],
  ["DELETE", "/agents/00000000-0000-4000-8000-000000000001", undefined],
  ["DELETE", "/agents/00000000-0000-4000-8000-000000000001/memory", undefined],
  ["DELETE", "/agents/00000000-0000-4000-8000-000000000001/memory/00000000-0000-4000-8000-000000000002", undefined],
  ["POST", "/grants", { agentId: "00000000-0000-4000-8000-000000000001" }],
  ["PATCH", "/grants/00000000-0000-4000-8000-000000000001", {}],
  ["DELETE", "/grants/00000000-0000-4000-8000-000000000001", undefined],
  ["POST", "/agents/00000000-0000-4000-8000-000000000001/executions", { task: "x" }],
  ["POST", "/executions/00000000-0000-4000-8000-000000000001/cancel", undefined],
  ["POST", "/executions/00000000-0000-4000-8000-000000000001/pause", undefined],
  ["POST", "/executions/00000000-0000-4000-8000-000000000001/resume", undefined],
  ["DELETE", "/executions/00000000-0000-4000-8000-000000000001", undefined],
  ["POST", "/approvals/00000000-0000-4000-8000-000000000001/approve", {}],
  ["POST", "/approvals/00000000-0000-4000-8000-000000000001/reject", {}],
  ["POST", "/approval-policies", { agentId: "00000000-0000-4000-8000-000000000001" }],
  ["PATCH", "/approval-policies/00000000-0000-4000-8000-000000000001", {}],
  ["DELETE", "/approval-policies/00000000-0000-4000-8000-000000000001", undefined],
  // M3: host access and MCP integrations
  ["POST", "/host/folders", { name: "x", path: "/tmp", mode: "ro" }],
  ["POST", "/host/terminal", { name: "x", allowedCommands: [], allowedCwds: [] }],
  ["DELETE", "/host/00000000-0000-4000-8000-000000000001", undefined],
  ["POST", "/integrations", { name: "x", url: "http://127.0.0.1:9/mcp" }],
  ["POST", "/integrations/00000000-0000-4000-8000-000000000001/refresh", undefined],
  ["PATCH", "/integrations/00000000-0000-4000-8000-000000000001/tools/00000000-0000-4000-8000-000000000002", {}],
  ["DELETE", "/integrations/00000000-0000-4000-8000-000000000001", undefined],
] as const;
/** Every readable route group: unauthenticated callers and rebound hosts must be refused on all of them. */
const PROTECTED_GET = [
  "/settings", "/host", "/integrations", "/dashboard", "/audit-records", "/agents", "/executions", "/approvals", "/approval-policies",
  "/providers", "/tools", "/resources", "/environments", "/environment-templates",
] as const;

describe("CSRF / Origin / Host guard", () => {
  it.each(MUTATING)("%s %s without X-Nexus-CSRF → 403 FORBIDDEN_ORIGIN", async (method, path, body) => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASS });
    const r = await c.request<{ code: string }>(method, path, { ...(body ? { body } : {}), csrf: false });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("FORBIDDEN_ORIGIN");
  });

  it.each(MUTATING)("%s %s with a foreign Origin → 403 FORBIDDEN_ORIGIN", async (method, path, body) => {
    const c = h.client();
    const r = await c.request<{ code: string }>(method, path, { ...(body ? { body } : {}), origin: "http://evil.example" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("FORBIDDEN_ORIGIN");
  });

  it.each([...PROTECTED_GET, "/auth/state", "/health"])("GET %s with a rebound Host → 403 FORBIDDEN_ORIGIN", async (path) => {
    const r = await raw("GET", path, { host: `attacker.example:${String(h.config.port)}` });
    expect(r.status).toBe(403);
    expect(JSON.parse(r.body).code).toBe("FORBIDDEN_ORIGIN");
  });

  it("rejects a foreign Origin even on GET", async () => {
    const r = await raw("GET", "/settings", { host: `127.0.0.1:${String(h.config.port)}`, origin: "http://evil.example" });
    expect(r.status).toBe(403);
  });

  it("rejects a loopback Origin on the wrong port", async () => {
    const r = await raw("GET", "/health", { host: `127.0.0.1:${String(h.config.port)}`, origin: "http://127.0.0.1:9" });
    expect(r.status).toBe(403);
  });

  it("allows a configured localhost origin", async () => {
    const r = await raw("GET", "/health", { host: `localhost:${String(h.config.port)}`, origin: `http://localhost:${String(h.config.port)}` });
    expect(r.status).toBe(200);
  });

  it("the CSRF check happens before authentication (no oracle for unauthenticated callers)", async () => {
    const r = await h.client().request<{ code: string }>("PATCH", "/settings", { body: {}, csrf: false });
    expect(r.body.code).toBe("FORBIDDEN_ORIGIN");
  });
});

describe("unauthenticated access", () => {
  it.each(PROTECTED_GET)("GET %s → 401 UNAUTHENTICATED", async (path) => {
    const r = await h.client().get<{ code: string }>(path);
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("UNAUTHENTICATED");
  });

  it("PATCH /settings and POST /auth/logout → 401 UNAUTHENTICATED", async () => {
    const c = h.client();
    expect((await c.patch<{ code: string }>("/settings", {})).body.code).toBe("UNAUTHENTICATED");
    expect((await c.post<{ code: string }>("/auth/logout")).body.code).toBe("UNAUTHENTICATED");
  });

  it("only /health, /auth/state, /auth/setup and /auth/login are public", async () => {
    const c = h.client();
    expect((await c.get("/health")).status).toBe(200);
    expect((await c.get("/auth/state")).status).toBe(200);
    const unknown = await c.get<{ code: string }>("/does-not-exist"); // unmatched routes never reach a handler
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("NOT_FOUND");
  });

  it("a forged or garbage session cookie is rejected", async () => {
    const r = await h.client().get("/settings", { headers: { cookie: "nexus_session=not-a-real-token" } });
    expect(r.status).toBe(401);
  });

  it("problem responses never include stack traces or secrets", async () => {
    const r = await h.client().post<{ code: string }>("/auth/login", { passphrase: PASS + "-wrong" });
    expect(r.text).not.toMatch(/at \w+.*\(.*:\d+:\d+\)/);
    expect(r.text).not.toContain(PASS);
  });
});

describe("every mutating route requires a session (after the CSRF check passes)", () => {
  it.each(MUTATING.filter(([, path]) => !path.startsWith("/auth/")))("%s %s without a session → 401 UNAUTHENTICATED", async (method, path, body) => {
    const r = await h.client().request<{ code: string }>(method, path, body ? { body } : {});
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("UNAUTHENTICATED");
  });
});

describe("realtime WebSocket", () => {
  const url = (): string => `ws://127.0.0.1:${String(h.config.port)}/api/ws`;

  it("closes an unauthenticated socket with 4401 before any subscription is served", async () => {
    const ws = new TestWsClient(url(), { origin: h.origin });
    await ws.opened;
    ws.send({ op: "subscribe", id: "s1", topic: "executions" });
    const closed = await ws.waitForClose();
    expect(closed.code).toBe(4401);
    expect(ws.frames.filter((f) => f["type"] === "event" || f["op"] === "event")).toHaveLength(0);
  });

  it("closes a socket with a foreign Origin with 4403, even with a valid session", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASS });
    const ws = new TestWsClient(url(), { cookie: c.sessionCookie ?? "", origin: "http://evil.example" });
    await ws.opened.catch(() => undefined);
    expect((await ws.waitForClose()).code).toBe(4403);
  });

  it.each(["host", "integrations", "dashboard", "approvals", "environments"])("an unauthenticated subscription to the %s topic is never served", async (topic) => {
    const ws = new TestWsClient(url(), { origin: h.origin });
    await ws.opened;
    ws.send({ op: "subscribe", id: "s1", topic });
    expect((await ws.waitForClose()).code).toBe(4401);
  });
});
