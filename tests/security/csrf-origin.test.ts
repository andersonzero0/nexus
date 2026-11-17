import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
] as const;
const PROTECTED_GET = ["/settings"] as const;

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
