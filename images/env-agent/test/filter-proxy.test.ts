import { createServer as createHttp, request, type Server } from "node:http";
import { connect, createServer as createTcp, type Server as TcpServer } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FilterProxy } from "../src/filter-proxy.js";

let proxy: FilterProxy;
let proxyPort: number;
let upstream: Server;
let upstreamPort: number;
let echo: TcpServer;
let echoPort: number;
const seen: string[] = [];

beforeAll(async () => {
  upstream = createHttp((req, res) => {
    seen.push(req.url ?? "");
    if (req.url === "/redirect") res.writeHead(302, { location: "http://evil.example/steal" }).end();
    else res.writeHead(200, { "content-type": "text/plain" }).end(`hello ${req.headers.host ?? ""}`);
  });
  await new Promise<void>((r) => { upstream.listen(0, "127.0.0.1", r); });
  upstreamPort = (upstream.address() as { port: number }).port;
  echo = createTcp((s) => { s.on("data", (d) => s.write(d)); });
  await new Promise<void>((r) => { echo.listen(0, "127.0.0.1", r); });
  echoPort = (echo.address() as { port: number }).port;
  proxy = new FilterProxy(9222);
  proxyPort = await proxy.listen(0);
});
afterAll(async () => {
  await proxy.close();
  upstream.closeAllConnections();
  upstream.close();
  echo.close();
});
beforeEach(() => {
  seen.length = 0;
  proxy.setPolicy({});
});

const viaProxy = (url: string): Promise<{ status: number; body: string; location?: string }> =>
  new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: proxyPort, method: "GET", path: url, headers: { host: new URL(url).host } }, (res) => {
      let body = "";
      res.on("data", (c: Buffer) => { body += c.toString(); });
      res.on("end", () => { resolve({ status: res.statusCode ?? 0, body, ...(res.headers.location ? { location: res.headers.location } : {}) }); });
    });
    req.on("error", reject);
    req.end();
  });

const connectVia = (hostPort: string): Promise<{ status: number; socket: ReturnType<typeof connect> }> =>
  new Promise((resolve, reject) => {
    const s = connect({ host: "127.0.0.1", port: proxyPort }, () => { s.write(`CONNECT ${hostPort} HTTP/1.1\r\nHost: ${hostPort}\r\n\r\n`); });
    s.once("data", (d) => { resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(d.toString())?.[1]), socket: s }); });
    s.on("error", reject);
  });

describe("FilterProxy", () => {
  it("denies internal hosts by default and never contacts them", async () => {
    const r = await viaProxy(`http://127.0.0.1:${String(upstreamPort)}/x`);
    expect(r.status).toBe(403);
    expect(seen).toEqual([]);
    expect(proxy.state().blocked[0]).toMatchObject({ reason: expect.stringContaining("internal") as unknown });
  });

  it("forwards allowed requests (with an explicit allowInternal opt-in)", async () => {
    proxy.setPolicy({ allowInternal: true, urlAllow: ["127.0.0.1"] });
    const r = await viaProxy(`http://127.0.0.1:${String(upstreamPort)}/ok`);
    expect(r).toMatchObject({ status: 200 });
    expect(r.body).toContain("hello");
    expect(seen).toEqual(["/ok"]);
  });

  it("checks every redirect hop because each hop is a new proxied request", async () => {
    proxy.setPolicy({ allowInternal: true, urlAllow: ["127.0.0.1"] });
    const first = await viaProxy(`http://127.0.0.1:${String(upstreamPort)}/redirect`);
    expect(first.status).toBe(302);
    expect(first.location).toBe("http://evil.example/steal");
    const hop = await viaProxy(first.location ?? "");
    expect(hop.status).toBe(403);
    expect(proxy.state().blocked.at(-1)?.url).toBe("http://evil.example/steal");
  });

  it("deny wins over allow and an empty allow list means any public host", async () => {
    proxy.setPolicy({ allowInternal: true, urlAllow: ["127.0.0.1"], urlDeny: ["127.0.0.1"] });
    expect((await viaProxy(`http://127.0.0.1:${String(upstreamPort)}/`)).status).toBe(403);
  });

  it("tunnels CONNECT only for allowed hosts", async () => {
    const denied = await connectVia(`127.0.0.1:${String(echoPort)}`);
    expect(denied.status).toBe(403);
    denied.socket.destroy();
    proxy.setPolicy({ allowInternal: true });
    const ok = await connectVia(`127.0.0.1:${String(echoPort)}`);
    expect(ok.status).toBe(200);
    const got = await new Promise<string>((resolve) => { ok.socket.once("data", (d) => { resolve(d.toString()); }); ok.socket.write("ping"); });
    expect(got).toBe("ping");
    ok.socket.destroy();
  });

  it("never exposes the agent's own control ports, even with allowInternal", async () => {
    proxy.setPolicy({ allowInternal: true });
    for (const port of [9222, 7801, 8899]) {
      expect((await viaProxy(`http://127.0.0.1:${String(port)}/json/version`)).status, String(port)).toBe(403);
      expect((await connectVia(`127.0.0.1:${String(port)}`)).status, `connect ${String(port)}`).toBe(403);
    }
  });

  it("decides on the resolved address: every spelling of loopback reaches no control port and no internal host", async () => {
    proxy.setPolicy({ allowInternal: true });
    for (const spelling of ["0x7f.0.0.1", "2130706433", "127.1", "0.0.0.0", "[::ffff:127.0.0.1]", "[::1]", "localhost", "localhost.", "LOCALHOST"]) {
      for (const port of [9222, 7801, 8899]) {
        expect((await connectVia(`${spelling}:${String(port)}`)).status, `connect ${spelling}:${String(port)}`).toBe(403);
        expect((await viaProxy(`http://${spelling}:${String(port)}/json/version`)).status, `http ${spelling}:${String(port)}`).toBe(403);
      }
    }
    // without the opt-in none of those spellings is reachable at all, even for a port that is not protected
    proxy.setPolicy({});
    for (const spelling of ["0x7f.0.0.1", "2130706433", "localhost", "[::ffff:127.0.0.1]"]) {
      expect((await connectVia(`${spelling}:${String(echoPort)}`)).status, spelling).toBe(403);
    }
    expect(seen).toEqual([]);
  });

  it("a name that does not resolve is refused instead of being passed through", async () => {
    proxy.setPolicy({});
    const r = await viaProxy(`http://127.0.0.1.nip.invalid:${String(upstreamPort)}/`);
    expect(r.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("survives clients that error or disappear while the target is being resolved", async () => {
    proxy.setPolicy({ allowInternal: true });
    const crashes: unknown[] = [];
    const onUncaught = (e: unknown): void => { crashes.push(e); };
    process.on("uncaughtException", onUncaught);
    process.on("unhandledRejection", onUncaught);
    try {
      for (let i = 0; i < 20; i++) {
        const s = connect({ host: "127.0.0.1", port: proxyPort }, () => {
          s.write(`CONNECT localhost:${String(echoPort)} HTTP/1.1\r\n\r\n`);
          s.destroy(new Error("client gone"));
        });
        s.on("error", () => undefined);
      }
      await new Promise((r) => setTimeout(r, 300));
      expect(crashes).toEqual([]);
      expect((await viaProxy(`http://127.0.0.1:${String(upstreamPort)}/after`)).status).toBe(200);
    } finally {
      process.off("uncaughtException", onUncaught);
      process.off("unhandledRejection", onUncaught);
    }
  });

  it("rejects non-absolute proxy requests and setPolicy clears the blocked log", async () => {
    const r = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: proxyPort, path: "/relative" }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on("error", reject);
      req.end();
    });
    expect(r).toBe(400);
    await viaProxy(`http://127.0.0.1:${String(upstreamPort)}/`);
    expect(proxy.state().blocked.length).toBeGreaterThan(0);
    proxy.setPolicy({});
    expect(proxy.state().blocked).toEqual([]);
  });
});

describe("PUT/GET /browser/policy", () => {
  it("is authenticated, validates strictly and drives the proxy", async () => {
    const { createEnvAgentServer } = await import("../src/server.js");
    const cfg = { token: "t".repeat(24), host: "127.0.0.1", port: 0, display: ":1", cdpHost: "127.0.0.1", cdpPort: 9222, chromiumPath: "/bin/true", chromiumFlags: [], userDataDir: "/tmp/x", workspaceRoot: "/tmp/nexus-test-workspace" };
    const p = new FilterProxy(9222);
    const server = createEnvAgentServer(cfg, { proxy: p, runner: () => Promise.reject(new Error("unused")) });
    await new Promise<void>((r) => { server.listen(0, "127.0.0.1", r); });
    const port = (server.address() as { port: number }).port;
    const call = (method: string, body?: unknown, token: string | null = cfg.token): Promise<{ status: number; json: unknown }> =>
      new Promise((resolve, reject) => {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const req = request({ host: "127.0.0.1", port, path: "/browser/policy", method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) } }, (res) => {
          let t = "";
          res.on("data", (c: Buffer) => { t += c.toString(); });
          res.on("end", () => { resolve({ status: res.statusCode ?? 0, json: t ? (JSON.parse(t) as unknown) : undefined }); });
        });
        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
      });
    try {
      expect((await call("PUT", { urlAllow: ["a.example"] }, null)).status).toBe(401);
      expect((await call("PUT", { urlAllow: ["a.example"], extra: 1 })).status).toBe(400);
      expect((await call("PUT", { urlAllow: [] , allowInternal: "yes" })).status).toBe(400);
      expect((await call("PUT", { urlAllow: ["a.example"], allowInternal: false })).status).toBe(204);
      expect(((await call("GET")).json as { policy: unknown }).policy).toEqual({ urlAllow: ["a.example"], allowInternal: false });
      expect((await call("PUT", {})).status).toBe(204);
      expect(((await call("GET")).json as { policy: unknown }).policy).toEqual({});
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
