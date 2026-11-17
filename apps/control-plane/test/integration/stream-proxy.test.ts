import { request as httpRequest } from "node:http";
import { seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import { StreamProxyService } from "../../src/modules/environments/stream-proxy/stream-proxy.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { FakeRuntime } from "../helpers/fake-runtime.js";
import { PASSPHRASE, loggedInClient } from "../helpers/scenario.js";
import { desktopImageBuilt, startRealDesktop, type RealDesktop } from "../helpers/real-desktop.js";

let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let desktop: RealDesktop;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;

interface Session { streamPath: string; token: string; expiresAt: string; quality: string }
// TestApiClient keeps ONE cookie, so a Set-Cookie from the stream session would replace the login session. A browser
// keeps both; these helpers send cookies explicitly.
const logins = new WeakMap<TestApiClient, string>();
const sessionCookie = (client: TestApiClient): string => logins.get(client) ?? client.sessionCookie ?? "";
const open = async (client: TestApiClient, mode: "view" | "control"): Promise<{ status: number; body: Session; setCookie: string | null }> => {
  const r = await fetch(`${h.baseUrl}/environments/${env.id}/stream/session`, { method: "POST", headers: { cookie: sessionCookie(client), origin: h.origin, "x-nexus-csrf": "1", "content-type": "application/json" }, body: JSON.stringify({ mode }) });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Session, setCookie: r.headers.get("set-cookie") };
};
const get = (path: string, cookie: string): Promise<Response> => fetch(`${h.origin}${path}`, { headers: { cookie }, redirect: "manual" });
/** fetch() cannot override Host, so use a raw request to send a rebinding-style Host. */
const getWithHost = (path: string, cookie: string, host: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const u = new URL(h.origin);
    const req = httpRequest({ host: u.hostname, port: u.port, path, headers: { cookie, host } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject);
    req.end();
  });
const streamCookie = (client: TestApiClient, token: string): string => `${sessionCookie(client)}; nexus_stream=${token}`;

/** Connects through the proxy and reports what Selkies said about the session (role and input access). */
const roles = (path: string, cookie: string, origin: string | undefined = h.origin): Promise<string> =>
  new Promise((resolve) => {
    const ws = new WebSocket(`${h.origin.replace("http", "ws")}${path}api/websockets`, ["selkies"], { headers: { cookie, ...(origin ? { origin } : {}) } });
    let got = "";
    const done = (v: string): void => { ws.removeAllListeners(); ws.on("error", () => undefined); ws.terminate(); resolve(v); };
    ws.on("unexpected-response", (_q, r) => { done(`rejected ${String(r.statusCode)}`); });
    ws.on("error", (e) => { done(`error ${e.message}`); });
    ws.on("close", (code) => { done(got || `closed ${String(code)}`); });
    ws.on("message", (d) => {
      const t = (d as Buffer).toString();
      if (t.startsWith("AUTH_SUCCESS") || t.startsWith("MK_ACCESS")) got += `${t} | `;
      if (t.startsWith("MK_ACCESS")) done(got);
    });
    setTimeout(() => { done(got || "timeout"); }, 20_000).unref();
  });

beforeAll(async () => {
  if (!desktopImageBuilt) return;
  desktop = await startRealDesktop();
  h = await startHarness({}, {});
  c = await loggedInClient(h);
  logins.set(c, c.sessionCookie ?? "");
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  const crypto = h.app.get<CryptoService>(CRYPTO);
  env = await seedRunningDesktopEnvironment(h.sql, { name: "stream-env", secrets: { envAgentToken: desktop.token, streamPassword: desktop.streamPassword, streamMasterToken: desktop.masterToken }, seal: (p) => crypto.encrypt(p) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  rt.endpoints = { envAgentUrl: desktop.envAgentUrl, streamUrl: desktop.envAgentUrl.replace(":7801", ":3000") };
}, 150_000);
afterAll(async () => {
  (desktop as RealDesktop | undefined)?.stop();
  await (rt as FakeRuntime | undefined)?.stop();
  await (h as Harness | undefined)?.stop();
});

describe.skipIf(!desktopImageBuilt)("stream proxy against the real desktop image (T153/T126)", () => {
  it("requires a login session to even ask for a stream session or reach the stream path", async () => {
    const anon = h.client();
    expect((await anon.post(`/environments/${env.id}/stream/session`, { mode: "view" })).status).toBe(401);
    expect((await get(`/api/environments/${env.id}/stream/view/`, "")).status).toBe(401);
    expect((await c.post(`/environments/${env.id}/stream/session`, { mode: "root" })).status).toBe(400);
    expect((await c.post(`/environments/00000000-0000-4000-8000-000000000000/stream/session`, { mode: "view" })).status).toBe(404);
  });

  it("issues a view session: scoped HttpOnly cookie, quality from settings, token never in a response header", async () => {
    const s = await open(c, "view");
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ streamPath: `/api/environments/${env.id}/stream/view/`, quality: "balanced" });
    expect(s.body.token.length).toBeGreaterThanOrEqual(30);
    expect(new Date(s.body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(s.setCookie).toMatch(/nexus_stream=/);
    expect(s.setCookie).toMatch(/HttpOnly/i);
    expect(s.setCookie).toMatch(/SameSite=Strict/i);
    expect(s.setCookie).toContain(`Path=/api/environments/${env.id}/stream/view/`);
  });

  it("serves the Selkies page only with the session cookie AND a valid stream token for that path", async () => {
    const view = await open(c, "view");
    const path = view.body.streamPath;
    const ok = await get(path, streamCookie(c, view.body.token));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toMatch(/<html|<!doctype/i);
    expect(ok.headers.get("set-cookie")).toBeNull();
    expect(ok.headers.get("cache-control")).toContain("no-store");
    expect((await get(path, sessionCookie(c))).status).toBe(403); // no stream token
    expect((await get(path, streamCookie(c, "x".repeat(32)))).status).toBe(403); // wrong token
    expect((await get(path, `nexus_stream=${view.body.token}`)).status).toBe(401); // no login session
    expect(await getWithHost(path, streamCookie(c, view.body.token), "evil.example")).toBe(403);
    expect((await get(`/api/environments/${env.id}/stream/control/`, streamCookie(c, view.body.token))).status).toBe(403); // wrong mode for the token
    const post = await fetch(`${h.origin}${path}`, { method: "POST", headers: { cookie: streamCookie(c, view.body.token), origin: h.origin, "x-nexus-csrf": "1" } });
    expect(post.status).toBe(405);
  });

  it("never lets the path escape to another host or reach Selkies' control endpoints", async () => {
    const view = await open(c, "view");
    const cookie = streamCookie(c, view.body.token);
    const base = view.body.streamPath;
    // raw requests: fetch() would normalize these paths before sending them
    const rawStatus = (path: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const u = new URL(h.origin);
        const req = httpRequest({ host: u.hostname, port: u.port, path, headers: { cookie } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
        req.on("error", reject);
        req.end();
      });
    for (const evil of ["\\evil.example/x", "%5Cevil.example/x", "%2e%2e/api/tokens", "..%2f..%2fetc", "a/../../b", "%00", "api/%74okens", "api/%46iles", "a%2Fb", "a//b", "api//tokens"]) {
      expect(await rawStatus(`${base}${evil.startsWith("/") ? evil.slice(1) : evil}`), evil).toBe(400);
    }
    // allowlist: control endpoints, TURN credentials, the gamepad db, unknown names and nested asset paths are all refused
    for (const denied of ["api/tokens", "api/files", "api/sessions/x", "api/switch", "api/recording", "api/turn", "api/status/x", "jsdb/mac/2dc8-6728.json", "assets/a/b.js", "assets/", "anything-new", ".env"]) {
      expect(await rawStatus(`${base}${denied}`), denied).toBe(400);
    }
  });

  it("serves the stream page with a CSP, frame and resource policies of its own", async () => {
    const view = await open(c, "view");
    const r = await get(view.body.streamPath, streamCookie(c, view.body.token));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(r.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(r.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("a token is useless from another login session", async () => {
    const view = await open(c, "view");
    const other = h.client();
    expect((await other.post("/auth/login", { passphrase: PASSPHRASE })).status).toBe(204);
    logins.set(other, other.sessionCookie ?? "");
    expect((await get(view.body.streamPath, streamCookie(other, view.body.token))).status).toBe(403);
  });

  it("view stream: Selkies reports the viewer role with no input access; a browser-supplied ?token= is ignored", async () => {
    const view = await open(c, "view");
    const r = await roles(view.body.streamPath, streamCookie(c, view.body.token));
    expect(r).toMatch(/"role": ?"viewer"/);
    expect(r).toContain("MK_ACCESS,0");
    const sneaky = await roles(`${view.body.streamPath}?token=control-forged&`, streamCookie(c, view.body.token));
    expect(sneaky).not.toContain("controller");
  }, 60_000);

  it("reports whether a stream is connected, to a logged-in owner only", async () => {
    const status = async (): Promise<{ status: number; connected?: boolean }> => {
      const r = await fetch(`${h.baseUrl}/environments/${env.id}/stream/status`, { headers: { cookie: sessionCookie(c), origin: h.origin } });
      return { status: r.status, ...(r.ok ? ((await r.json()) as { connected: boolean }) : {}) };
    };
    expect((await fetch(`${h.baseUrl}/environments/${env.id}/stream/status`)).status).toBe(401);
    expect(await status()).toEqual({ status: 200, connected: false });
    const view = await open(c, "view");
    const ws = new WebSocket(`${h.origin.replace("http", "ws")}${view.body.streamPath}api/websockets`, ["selkies"], { headers: { cookie: streamCookie(c, view.body.token), origin: h.origin } });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.on("message", (d) => { if ((d as Buffer).toString().startsWith("AUTH_SUCCESS")) resolve(); });
        ws.on("error", reject);
        setTimeout(() => { reject(new Error("no AUTH_SUCCESS")); }, 20_000).unref();
      });
      expect(await status()).toEqual({ status: 200, connected: true });
    } finally {
      ws.terminate();
    }
    await new Promise((r) => setTimeout(r, 500));
    expect(await status()).toEqual({ status: 200, connected: false });
  }, 60_000);

  it("rejects WebSocket handshakes from a foreign Origin, without a token, or without a session", async () => {
    const view = await open(c, "view");
    expect(await roles(view.body.streamPath, streamCookie(c, view.body.token), "http://evil.example")).toBe("rejected 403");
    expect(await roles(view.body.streamPath, sessionCookie(c))).toBe("rejected 403");
    expect(await roles(view.body.streamPath, `nexus_stream=${view.body.token}`)).toBe("rejected 401");
  }, 60_000);

  it("control streams need an active take-control lease; with one Selkies grants the controller role, and ending control closes it", async () => {
    expect((await open(c, "control")).status).toBe(409);
    await h.sql.query("INSERT INTO nexus.resource_leases (id, resource_id, holder_kind) VALUES (gen_random_uuid(), $1, 'user_control')", [env.desktop.id]);
    try {
      const ctl = await open(c, "control");
      expect(ctl.status).toBe(200);
      expect(ctl.body.streamPath).toBe(`/api/environments/${env.id}/stream/control/`);
      const cookie = streamCookie(c, ctl.body.token);
      const r = await new Promise<{ roles: string; closeCode: number }>((resolve) => {
        const ws = new WebSocket(`${h.origin.replace("http", "ws")}${ctl.body.streamPath}api/websockets`, ["selkies"], { headers: { cookie, origin: h.origin } });
        let got = "";
        ws.on("message", (d) => {
          const t = (d as Buffer).toString();
          if (t.startsWith("AUTH_SUCCESS") || t.startsWith("MK_ACCESS")) got += `${t} | `;
          if (t.startsWith("MK_ACCESS")) {
            h.app.get(StreamProxyService).endControl(env.ownerId, env.id).catch(() => undefined);
          }
        });
        ws.on("close", (code) => { resolve({ roles: got, closeCode: code }); });
        setTimeout(() => { ws.terminate(); resolve({ roles: got, closeCode: -1 }); }, 20_000).unref();
      });
      expect(r.roles).toMatch(/"role": ?"controller"/);
      expect(r.roles).toContain("MK_ACCESS,1");
      expect(r.closeCode).toBe(4403);
      // the control token no longer works after control ended
      expect((await get(ctl.body.streamPath, cookie)).status).toBe(403);
    } finally {
      await h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE resource_id = $1 AND released_at IS NULL", [env.desktop.id]);
    }
    expect((await open(c, "control")).status).toBe(409);
  }, 90_000);

  it("spaces Selkies handshakes per environment (>= 2 s) so the 4029 rate limit never trips", async () => {
    const view = await open(c, "view");
    const cookie = streamCookie(c, view.body.token);
    const t0 = Date.now();
    const [a, b] = await Promise.all([roles(view.body.streamPath, cookie), roles(view.body.streamPath, cookie)]);
    expect(a).toContain("viewer");
    expect(b).toContain("viewer");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(2000);
  }, 60_000);
});
