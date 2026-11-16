import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { startHarness, type Harness } from "../helpers/app-harness.js";

const PASS = "correct horse battery staple";
let h: Harness;

beforeAll(async () => {
  h = await startHarness({ NEXUS_SESSION_IDLE_S: "3600", NEXUS_SESSION_ABSOLUTE_S: "86400" });
}, 180_000);
afterAll(async () => {
  await h.stop();
});

async function sql<T = unknown>(text: string, params: unknown[] = []): Promise<T[]> {
  const c = new Client({ connectionString: h.postgres.url });
  await c.connect();
  try {
    return (await c.query(text, params)).rows as T[];
  } finally {
    await c.end();
  }
}

describe("auth flow", () => {
  it("reports setupRequired while no user exists and 401s protected routes", async () => {
    const c = h.client();
    const state = await c.get<{ setupRequired: boolean; authenticated: boolean }>("/auth/state");
    expect(state.status).toBe(200);
    expect(state.body).toEqual({ setupRequired: true, authenticated: false });
    const settings = await c.get("/settings");
    expect(settings.status).toBe(401);
    expect((settings.body as { code: string }).code).toBe("UNAUTHENTICATED");
    expect(settings.headers.get("content-type")).toContain("application/problem+json");
  });

  it("rejects a short passphrase with VALIDATION_FAILED", async () => {
    const r = await h.client().post<{ code: string; issues: unknown[] }>("/auth/setup", { passphrase: "short" });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("VALIDATION_FAILED");
    expect(r.body.issues.length).toBeGreaterThan(0);
  });

  it("sets up exactly once: first call 204 + cookie, later calls 409", async () => {
    const c = h.client();
    const first = await c.post("/auth/setup", { passphrase: PASS });
    expect(first.status).toBe(204);
    const setCookie = first.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("nexus_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const second = await h.client().post<{ code: string }>("/auth/setup", { passphrase: "another passphrase 123" });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("SETUP_ALREADY_COMPLETE");
    const users = await sql<{ n: number }>("SELECT count(*)::int AS n FROM nexus.local_users");
    expect(users[0]?.n).toBe(1);
  });

  it("stores only a hash of the session token and an argon2id passphrase hash", async () => {
    const c = h.client();
    const r = await c.post("/auth/login", { passphrase: PASS });
    expect(r.status).toBe(204);
    const token = decodeURIComponent((c.sessionCookie ?? "").split("=")[1] ?? "");
    const dump = JSON.stringify(await sql("SELECT * FROM nexus.sessions"));
    expect(dump).not.toContain(token);
    const [u] = await sql<{ passphrase_hash: string }>("SELECT passphrase_hash FROM nexus.local_users");
    expect(u?.passphrase_hash).toMatch(/^\$argon2id\$/);
    expect(u?.passphrase_hash).not.toContain(PASS);
  });

  it("serves protected routes with a session, and /auth/state shows authenticated", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASS });
    expect((await c.get("/settings")).status).toBe(200);
    const state = await c.get<{ authenticated: boolean; setupRequired: boolean }>("/auth/state");
    expect(state.body).toEqual({ setupRequired: false, authenticated: true });
  });

  it("logout invalidates the session", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASS });
    const stale = c.sessionCookie;
    expect((await c.post("/auth/logout")).status).toBe(204);
    const replay = h.client();
    const r = await replay.get("/settings", { headers: { cookie: stale ?? "" } });
    expect(r.status).toBe(401);
  });

  it("expires sessions after the idle timeout (12 h default)", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASS });
    await sql("UPDATE nexus.sessions SET last_seen_at = now() - interval '13 hours', expires_at = now() + interval '1 day'");
    // config here uses 1 h idle; 13 h idle is expired either way
    expect((await c.get("/settings")).status).toBe(401);
  });

  it("expires sessions at the absolute limit (7 d default)", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASS });
    await sql("UPDATE nexus.sessions SET expires_at = now() - interval '1 second', last_seen_at = now()");
    expect((await c.get("/settings")).status).toBe(401);
  });

  it("rate-limits repeated failed logins (429 + Retry-After) and wrong passphrase is 401", async () => {
    const c = h.client();
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await c.post("/auth/login", { passphrase: `wrong-${String(i)}` })).status);
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(codes.slice(5)).toEqual([429, 429]);
    const blocked = await c.post("/auth/login", { passphrase: PASS });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("audits login failures and successes", async () => {
    const rows = await sql<{ action: string; outcome: string }>("SELECT action, outcome FROM nexus.audit_records WHERE action LIKE 'auth.%'");
    expect(rows.some((r) => r.action === "auth.setup" && r.outcome === "success")).toBe(true);
    expect(rows.some((r) => r.action === "auth.login" && r.outcome === "denied")).toBe(true);
  });
});

describe("login rate limit under concurrency", () => {
  it("concurrent wrong passphrases cannot exceed the failure limit (no TOCTOU bypass)", async () => {
    const fresh = await startHarness(); // fresh app = fresh limiter
    try {
      await fresh.client().post("/auth/setup", { passphrase: PASS });
      const results = await Promise.all(Array.from({ length: 20 }, (_, i) => fresh.client().post("/auth/login", { passphrase: `wrong-concurrent-${String(i)}` })));
      expect(results.filter((r) => r.status === 401).length).toBeLessThanOrEqual(5);
      expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(15);
    } finally {
      await fresh.stop();
    }
  }, 120_000);
});
