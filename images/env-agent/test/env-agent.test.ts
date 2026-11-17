import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { EnvAgentHealthSchema } from "@nexus/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { isAuthorized } from "../src/auth.js";
import { BrowserControl } from "../src/browser.js";
import type { EnvAgentConfig } from "../src/config.js";
import { buildXdotoolCommands } from "../src/desktop.js";
import type { CommandRunner } from "../src/exec.js";
import { createEnvAgentServer } from "../src/server.js";

const TOKEN = "t0ken-for-tests-0123456789";
const SCREEN = { width: 1280, height: 720 };

/** Fake Chromium: `/json/version` + a browser WebSocket endpoint that echoes and records the handshake headers. */
interface FakeChromium {
  readonly port: number;
  readonly upgradeHeaders: IncomingHttpHeaders[];
  readonly up: boolean;
  start(): Promise<void>;
  stop(): Promise<void>;
}
function fakeChromium(port = 0): FakeChromium {
  const upgradeHeaders: IncomingHttpHeaders[] = [];
  let server: Server | undefined;
  let wss: WebSocketServer | undefined;
  const self: FakeChromium = {
    get port() {
      return (server?.address() as AddressInfo | null)?.port ?? port;
    },
    upgradeHeaders,
    get up() {
      return server?.listening ?? false;
    },
    async start() {
      server = createServer((req, res) => {
        if (req.url === "/json/version") {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ Browser: "Chrome/156", webSocketDebuggerUrl: `ws://127.0.0.1:${String((server?.address() as AddressInfo).port)}/devtools/browser/abc` }));
        } else {
          res.writeHead(404).end();
        }
      });
      wss = new WebSocketServer({ server, path: "/devtools/browser/abc" });
      wss.on("connection", (ws, req) => {
        upgradeHeaders.push(req.headers);
        ws.on("message", (m, isBinary) => {
          ws.send(isBinary ? m : `echo:${(m as Buffer).toString("utf8")}`, { binary: isBinary });
        });
      });
      await new Promise<void>((r) => server?.listen(port, "127.0.0.1", r));
    },
    async stop() {
      for (const c of wss?.clients ?? []) c.terminate();
      wss?.close();
      await new Promise<void>((r) => {
        if (server?.listening) server.close(() => { r(); });
        else r();
      });
    },
  };
  return self;
}

/** Fake X tooling. Records every invocation; geometry and cursor behave like a real display. */
function fakeRunner() {
  const calls: { command: string; args: readonly string[] }[] = [];
  let cursor = { x: 0, y: 0 };
  let failXdotool = false;
  const run: CommandRunner = (command, args, options) => {
    calls.push({ command, args });
    const ok = (stdout: string | Buffer) => Promise.resolve({ code: 0, stdout: Buffer.from(stdout), stderr: "" });
    if (command === "xdotool") {
      if (failXdotool) return Promise.resolve({ code: 1, stdout: Buffer.alloc(0), stderr: "Can't open display" });
      if (args[0] === "getdisplaygeometry") return ok(`${String(SCREEN.width)} ${String(SCREEN.height)}\n`);
      if (args[0] === "getmouselocation") return ok(`X=${String(cursor.x)}\nY=${String(cursor.y)}\nSCREEN=0\nWINDOW=1\n`);
      if (args[0] === "mousemove") cursor = { x: Number(args[1]), y: Number(args[2]) };
      return ok("");
    }
    if (command === "import") return ok("PNG:full");
    if (command === "convert") return ok(`${options?.input?.toString() ?? ""}|${args.join(" ")}`);
    return Promise.resolve({ code: 127, stdout: Buffer.alloc(0), stderr: "not found" });
  };
  return {
    run,
    calls,
    xdotool: () => calls.filter((c) => c.command === "xdotool" && c.args[0] !== "getdisplaygeometry" && c.args[0] !== "getmouselocation"),
    failXdotool: (v: boolean) => {
      failXdotool = v;
    },
  };
}

let chromium: FakeChromium;
let runner: ReturnType<typeof fakeRunner>;
let server: Server;
let baseUrl: string;
let clock = 1_000_000;
let launches = 0;
let cfg: EnvAgentConfig;
let chromiumToLaunch: FakeChromium | undefined;

async function boot(): Promise<void> {
  chromium = fakeChromium();
  await chromium.start();
  runner = fakeRunner();
  clock = 1_000_000;
  launches = 0;
  cfg = { token: TOKEN, host: "127.0.0.1", port: 0, display: ":1", cdpHost: "127.0.0.1", cdpPort: chromium.port, chromiumPath: "/usr/bin/chromium", chromiumFlags: [], userDataDir: "/tmp/x", workspaceRoot: "/tmp/nexus-test-workspace" };
  server = createEnvAgentServer(cfg, { runner: runner.run, now: () => clock });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}
async function shutdown(): Promise<void> {
  await new Promise<void>((r) => {
    server.closeAllConnections();
    server.close(() => { r(); });
  });
  await chromium.stop();
  await chromiumToLaunch?.stop();
  chromiumToLaunch = undefined;
}

interface Json {
  ok?: boolean;
  error: { code: string; message: string };
  [k: string]: unknown;
}
interface Resp {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  json: () => Json;
}
function call(method: string, path: string, body?: unknown, token: string | null = TOKEN, rawBody?: string): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
    const req = httpRequest(`${baseUrl}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(payload ? { "content-type": "application/json" } : {}) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: buf, json: () => JSON.parse(buf.toString("utf8")) as Json });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe("auth", () => {
  beforeAll(boot);
  afterAll(shutdown);

  it("rejects every request without a valid bearer token — including unknown routes and wrong methods", async () => {
    for (const [m, p] of [["GET", "/health"], ["POST", "/desktop/screenshot"], ["GET", "/desktop/cursor"], ["POST", "/desktop/input"], ["POST", "/browser/ensure"], ["GET", "/nope"], ["DELETE", "/health"]] as const) {
      const none = await call(m, p, undefined, null);
      expect(none.status, `${m} ${p} no token`).toBe(401);
      expect(none.headers["www-authenticate"]).toBe("Bearer");
      const wrong = await call(m, p, undefined, "wrong-token-wrong-token");
      expect(wrong.status, `${m} ${p} wrong token`).toBe(401);
    }
    expect(runner.calls).toHaveLength(0); // nothing was executed on behalf of an unauthenticated caller
  });

  it("isAuthorized is exact: right token only, no prefix/suffix/length tricks, empty never matches", () => {
    expect(isAuthorized(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(isAuthorized(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(isAuthorized(`Bearer ${TOKEN.slice(0, -1)}`, TOKEN)).toBe(false);
    expect(isAuthorized(`bearer ${TOKEN}`, TOKEN)).toBe(false);
    expect(isAuthorized(TOKEN, TOKEN)).toBe(false);
    expect(isAuthorized("Bearer ", "")).toBe(false);
    expect(isAuthorized(undefined, TOKEN)).toBe(false);
  });

  it("unknown route is 404 and wrong method is 405 once authenticated", async () => {
    expect((await call("GET", "/nope")).status).toBe(404);
    expect((await call("DELETE", "/health")).status).toBe(405);
  });
});

describe("GET /health", () => {
  beforeEach(boot);
  afterEach(shutdown);

  it("reports ready, display, resolution and chromium state matching the contract schema", async () => {
    const r = await call("GET", "/health");
    expect(r.status).toBe(200);
    expect(EnvAgentHealthSchema.parse(r.json())).toEqual({ ready: true, display: ":1", resolution: SCREEN, chromium: "running" });
  });

  it("is not ready (still 200) when the display is unreachable, and says chromium is down when CDP is closed", async () => {
    runner.failXdotool(true);
    await chromium.stop();
    const h = EnvAgentHealthSchema.parse((await call("GET", "/health")).json());
    expect(h).toMatchObject({ ready: false, resolution: null, chromium: "down" });
  });
});

describe("desktop screenshot and cursor", () => {
  beforeEach(boot);
  afterEach(shutdown);

  it("defaults to full-size webp with X-Width/X-Height", async () => {
    const r = await call("POST", "/desktop/screenshot", {});
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("image/webp");
    expect(r.headers["x-width"]).toBe("1280");
    expect(r.headers["x-height"]).toBe("720");
    expect(r.body.toString()).toBe("PNG:full|png:- webp:-");
  });

  it("an empty body is accepted; scale shrinks the image but reports the real screen size too", async () => {
    const r = await call("POST", "/desktop/screenshot", { format: "webp", scale: 0.5 });
    expect(r.headers["x-width"]).toBe("640");
    expect(r.headers["x-height"]).toBe("360");
    expect(r.headers["x-screen-width"]).toBe("1280");
    expect(r.body.toString()).toBe("PNG:full|png:- -resize 640x360! webp:-");
    expect((await call("POST", "/desktop/screenshot")).status).toBe(200);
  });

  it("png at scale 1 skips conversion", async () => {
    const r = await call("POST", "/desktop/screenshot", { format: "png" });
    expect(r.headers["content-type"]).toBe("image/png");
    expect(r.body.toString()).toBe("PNG:full");
    expect(runner.calls.some((c) => c.command === "convert")).toBe(false);
  });

  it.each([{ scale: 0.1 }, { scale: 1.5 }, { format: "gif" }, { unknown: true }])("rejects invalid request %j with 400", async (body) => {
    const r = await call("POST", "/desktop/screenshot", body);
    expect(r.status).toBe(400);
    expect(r.json().error.code).toBe("VALIDATION_FAILED");
  });

  it("returns 502 SCREENSHOT_FAILED instead of an empty image when capture fails", async () => {
    runner.failXdotool(true);
    const r = await call("POST", "/desktop/screenshot", {});
    expect(r.status).toBe(502);
  });

  it("GET /desktop/cursor returns the pointer position", async () => {
    await call("POST", "/desktop/input", { action: "move", x: 40, y: 50 });
    expect((await call("GET", "/desktop/cursor")).json()).toEqual({ x: 40, y: 50 });
  });
});

describe("desktop input", () => {
  beforeEach(boot);
  afterEach(shutdown);

  it("move/click/drag/scroll/key/type all succeed and return the cursor", async () => {
    const actions = [
      { action: "move", x: 10, y: 20 },
      { action: "click", x: 100, y: 200, button: "right", count: 2 },
      { action: "drag", from: { x: 1, y: 2 }, to: { x: 300, y: 400 } },
      { action: "scroll", x: 5, y: 5, dx: 0, dy: 3 },
      { action: "key", keys: ["ctrl", "l"] },
      { action: "type", text: "hello world" },
    ];
    for (const a of actions) {
      const r = await call("POST", "/desktop/input", a);
      expect(r.status, JSON.stringify(a)).toBe(200);
      expect(r.json().ok).toBe(true);
    }
    expect(runner.xdotool().map((c) => c.args[0])).toEqual(["mousemove", "mousemove", "click", "mousemove", "mousedown", "mousemove", "mouseup", "mousemove", "click", "key", "type"]);
  });

  it("is bounded to the screen: out-of-range coordinates are 400 OUT_OF_BOUNDS and nothing is sent to X", async () => {
    const bad = [
      { action: "move", x: 1280, y: 0 },
      { action: "move", x: 0, y: 720 },
      { action: "move", x: -1, y: 5 },
      { action: "click", x: 5000, y: 5 },
      { action: "scroll", x: 0, y: 9999, dx: 0, dy: 1 },
      { action: "drag", from: { x: 0, y: 0 }, to: { x: 1280, y: 10 } },
      { action: "drag", from: { x: -5, y: 0 }, to: { x: 10, y: 10 } },
    ];
    for (const a of bad) {
      const r = await call("POST", "/desktop/input", a);
      expect(r.status, JSON.stringify(a)).toBe(400);
      expect(r.json().error.code).toBe("OUT_OF_BOUNDS");
    }
    expect(runner.xdotool()).toHaveLength(0);
    expect((await call("POST", "/desktop/input", { action: "move", x: 1279, y: 719 })).status).toBe(200);
  });

  it("limits typed text to 10,000 characters", async () => {
    expect((await call("POST", "/desktop/input", { action: "type", text: "a".repeat(10_000) })).status).toBe(200);
    const r = await call("POST", "/desktop/input", { action: "type", text: "a".repeat(10_001) });
    expect(r.status).toBe(400);
    expect(r.json().error.code).toBe("VALIDATION_FAILED");
  });

  it("passes text as one argv element after `--`, so a leading dash or shell metacharacters stay literal", async () => {
    const text = "--delay 0; rm -rf / $(id) `id`";
    await call("POST", "/desktop/input", { action: "type", text });
    const typed = runner.xdotool().find((c) => c.args[0] === "type");
    expect(typed?.args.at(-1)).toBe(text);
    expect(typed?.args.at(-2)).toBe("--");
  });

  it.each([{ action: "key", keys: [] }, { action: "key", keys: ["ctrl; reboot"] }, { action: "key", keys: ["--help"] }, { action: "nope" }, { action: "scroll", x: 1, y: 1, dx: 500, dy: 0 }, { action: "move", x: 1.5, y: 2 }])("rejects malformed action %j", async (a) => {
    expect((await call("POST", "/desktop/input", a)).status).toBe(400);
    expect(runner.xdotool()).toHaveLength(0);
  });

  it("rate-limits to 50 actions per second with Retry-After, and recovers as the window slides", async () => {
    for (let i = 0; i < 50; i++) expect((await call("POST", "/desktop/input", { action: "move", x: i, y: i })).status).toBe(200);
    const limited = await call("POST", "/desktop/input", { action: "move", x: 1, y: 1 });
    expect(limited.status).toBe(429);
    expect(limited.json().error.code).toBe("RATE_LIMITED");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    const sent = runner.xdotool().length;
    clock += 1001;
    expect((await call("POST", "/desktop/input", { action: "move", x: 2, y: 2 })).status).toBe(200);
    expect(runner.xdotool().length).toBe(sent + 1);
  });

  it("malformed actions are rejected before the limiter, so they do not consume the action budget", async () => {
    for (let i = 0; i < 60; i++) expect((await call("POST", "/desktop/input", { action: "bogus" })).status).toBe(400);
    expect((await call("POST", "/desktop/input", { action: "move", x: 1, y: 1 })).status).toBe(200);
  });

  it("reports an X failure as 502 DESKTOP_COMMAND_FAILED", async () => {
    runner.failXdotool(true);
    const r = await call("POST", "/desktop/input", { action: "move", x: 1, y: 1 });
    expect(r.status).toBe(502);
    expect(r.json().error.code).toBe("DESKTOP_COMMAND_FAILED");
  });

  it("rejects bodies that are not JSON (400) or that are oversized (413)", async () => {
    expect((await call("POST", "/desktop/input", undefined, TOKEN, "{not json")).status).toBe(400);
    const big = await call("POST", "/desktop/input", undefined, TOKEN, JSON.stringify({ action: "type", text: "x".repeat(300 * 1024) }));
    expect(big.status).toBe(413);
  });
});

describe("buildXdotoolCommands", () => {
  it("maps each action to xdotool argv", () => {
    expect(buildXdotoolCommands({ action: "click", x: 1, y: 2, button: "middle", count: 3 })).toEqual([["mousemove", "1", "2"], ["click", "--repeat", "3", "--delay", "80", "2"]]);
    expect(buildXdotoolCommands({ action: "scroll", x: 1, y: 2, dx: -2, dy: -3 })).toEqual([
      ["mousemove", "1", "2"],
      ["click", "--repeat", "3", "--delay", "10", "4"],
      ["click", "--repeat", "2", "--delay", "10", "6"],
    ]);
    expect(buildXdotoolCommands({ action: "key", keys: ["ctrl", "shift", "t"] })).toEqual([["key", "--clearmodifiers", "--", "ctrl+shift+t"]]);
  });
});

describe("browser: ensure and CDP proxy", () => {
  beforeEach(boot);
  afterEach(shutdown);

  function cdp(headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }): WebSocket {
    return new WebSocket(`${baseUrl.replace("http", "ws")}/browser/cdp`, { headers });
  }
  const opened = (ws: WebSocket): Promise<void> => new Promise((res, rej) => { ws.once("open", () => { res(); }); ws.once("error", rej); ws.once("unexpected-response", (_r, resp) => { rej(new Error(`HTTP ${String(resp.statusCode)}`)); }); });
  const nextMessage = (ws: WebSocket): Promise<string> => new Promise((res) => { ws.once("message", (m) => { res((m as Buffer).toString("utf8")); }); });

  it("proxies text and binary frames both ways to Chromium", async () => {
    const ws = cdp();
    await opened(ws);
    const reply = nextMessage(ws);
    ws.send('{"id":1,"method":"Browser.getVersion"}');
    expect(await reply).toBe('echo:{"id":1,"method":"Browser.getVersion"}');
    const bin = new Promise<Buffer>((res) => { ws.once("message", (m) => { res(m as Buffer); }); });
    ws.send(Buffer.from([1, 2, 3]));
    expect([...(await bin)]).toEqual([1, 2, 3]);
    ws.close();
  });

  it("never forwards the agent bearer token or the caller's Origin/Host to Chromium", async () => {
    const ws = new WebSocket(`${baseUrl.replace("http", "ws")}/browser/cdp`, { headers: { authorization: `Bearer ${TOKEN}`, origin: "https://evil.example" } });
    await opened(ws);
    ws.close();
    const seen = chromium.upgradeHeaders.at(-1);
    expect(seen?.authorization).toBeUndefined();
    expect(seen?.origin).toBeUndefined();
    expect(seen?.host).toBe(`127.0.0.1:${String(chromium.port)}`);
  });

  it("rejects an unauthenticated or wrongly authenticated upgrade before touching Chromium", async () => {
    await expect(opened(cdp({}))).rejects.toThrow("HTTP 401");
    await expect(opened(cdp({ authorization: "Bearer nope-nope-nope-nope" }))).rejects.toThrow("HTTP 401");
    expect(chromium.upgradeHeaders).toHaveLength(0);
  });

  it("only upgrades /browser/cdp", async () => {
    const ws = new WebSocket(`${baseUrl.replace("http", "ws")}/browser/other`, { headers: { authorization: `Bearer ${TOKEN}` } });
    await expect(opened(ws)).rejects.toThrow("HTTP 404");
  });

  it("answers 503 BROWSER_DOWN when Chromium is not running", async () => {
    await chromium.stop();
    await expect(opened(cdp())).rejects.toThrow("HTTP 503");
  });

  it("POST /browser/ensure reports running without relaunching when Chromium is up", async () => {
    let launched = 0;
    const s = createEnvAgentServer(cfg, { runner: runner.run, now: () => clock, browser: new BrowserControl(cfg, () => clock, () => { launched++; }) });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${String((s.address() as AddressInfo).port)}`;
    const r = await fetch(`${url}/browser/ensure`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } });
    expect(await r.json()).toEqual({ status: "running" });
    expect(launched).toBe(0);
    s.closeAllConnections();
    s.close();
  });

  it("POST /browser/ensure starts Chromium when it is down, once even for concurrent calls", async () => {
    const port = cfg.cdpPort;
    await chromium.stop();
    chromiumToLaunch = fakeChromium(port);
    const launch = (): void => {
      launches++;
      void chromiumToLaunch?.start();
    };
    const s = createEnvAgentServer(cfg, { runner: runner.run, now: () => clock, browser: new BrowserControl(cfg, () => clock, launch) });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${String((s.address() as AddressInfo).port)}`;
    const headers = { authorization: `Bearer ${TOKEN}` };
    const [a, b] = await Promise.all([fetch(`${url}/browser/ensure`, { method: "POST", headers }), fetch(`${url}/browser/ensure`, { method: "POST", headers })]);
    expect(((await a.json()) as { status: string }).status).toBe("running");
    expect(((await b.json()) as { status: string }).status).toBe("running");
    expect(launches).toBe(1);
    s.closeAllConnections();
    s.close();
  });
});
