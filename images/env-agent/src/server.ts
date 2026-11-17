import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { z } from "zod";
import { BrowserPolicySchema, EnvAgentHealthSchema, type EnvAgentHealth } from "@nexus/contracts";
import { isAuthorized } from "./auth.js";
import { BrowserControl } from "./browser.js";
import type { EnvAgentConfig } from "./config.js";
import { Desktop } from "./desktop.js";
import { HttpError } from "./errors.js";
import { createSpawnRunner, type CommandRunner } from "./exec.js";
import { FilterProxy } from "./filter-proxy.js";
import { Workspace } from "./fs.js";
import { execInWorkspace } from "./terminal.js";

/** `type` text is capped at 10,000 characters; JSON escaping can inflate that, so allow a generous but bounded body. */
const MAX_BODY_BYTES = 256 * 1024;
/** `/fs/write` carries file content (up to FS_MAX_WRITE_BYTES, base64 or JSON-escaped), so it gets a larger bound. */
const MAX_FS_BODY_BYTES = 12 * 1024 * 1024;

export interface EnvAgentDeps {
  readonly runner?: CommandRunner;
  readonly now?: () => number;
  readonly browser?: BrowserControl;
  /** The filtering proxy whose policy `PUT /browser/policy` sets (a default is created when not given). */
  readonly proxy?: FilterProxy;
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "content-length": Buffer.byteLength(payload), ...headers });
  res.end(payload);
}

async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const buf = c as Buffer;
    size += buf.length;
    if (size > limit) throw new HttpError(413, "BODY_TOO_LARGE", `request body exceeds ${String(limit)} bytes`);
    chunks.push(buf);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "INVALID_JSON", "request body is not valid JSON");
  }
}

function errorBody(e: unknown): { status: number; body: unknown; headers: Record<string, string> } {
  if (e instanceof HttpError) return { status: e.status, body: { error: { code: e.code, message: e.message } }, headers: e.headers };
  if (e instanceof z.ZodError) {
    return { status: 400, body: { error: { code: "VALIDATION_FAILED", message: "request validation failed", issues: e.issues.map((i) => ({ path: i.path, message: i.message })) } }, headers: {} };
  }
  return { status: 500, body: { error: { code: "INTERNAL", message: "internal error" } }, headers: {} };
}

/** Creates the env-agent HTTP server (contracts/environment-runtime.md §B). Not listening yet. */
export function createEnvAgentServer(cfg: EnvAgentConfig, deps: EnvAgentDeps = {}): Server {
  const now = deps.now ?? Date.now;
  const run = deps.runner ?? createSpawnRunner({ ...process.env, DISPLAY: cfg.display });
  const desktop = new Desktop(cfg, run, now);
  const browser = deps.browser ?? new BrowserControl(cfg, now);
  const proxy = deps.proxy ?? new FilterProxy(cfg.cdpPort, now);
  const workspace = new Workspace(cfg.workspaceRoot);

  const health = async (): Promise<EnvAgentHealth> => {
    const resolution = await desktop.geometry().catch(() => null);
    return EnvAgentHealthSchema.parse({ ready: resolution !== null, display: cfg.display, resolution, chromium: await browser.status() });
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://env-agent");
    const method = req.method ?? "GET";
    const is = (m: string, p: string): boolean => method === m && url.pathname === p;
    if (is("GET", "/health")) {
      send(res, 200, await health());
      return;
    }
    if (is("POST", "/desktop/screenshot")) {
      const shot = await desktop.screenshot(await readJson(req));
      res.writeHead(200, { "content-type": shot.contentType, "content-length": shot.data.length, "cache-control": "no-store", "x-width": String(shot.width), "x-height": String(shot.height), "x-screen-width": String(shot.screen.width), "x-screen-height": String(shot.screen.height) });
      res.end(shot.data);
      return;
    }
    if (is("GET", "/desktop/cursor")) {
      send(res, 200, await desktop.cursor());
      return;
    }
    if (is("POST", "/desktop/input")) {
      send(res, 200, await desktop.input(await readJson(req)));
      return;
    }
    if (is("POST", "/browser/ensure")) {
      send(res, 200, { status: await browser.ensure() });
      return;
    }
    if (is("PUT", "/browser/policy")) {
      proxy.setPolicy(BrowserPolicySchema.parse(await readJson(req) ?? {}));
      res.writeHead(204).end();
      return;
    }
    if (is("GET", "/browser/policy")) {
      send(res, 200, proxy.state());
      return;
    }
    if (is("POST", "/fs/list")) {
      send(res, 200, await workspace.list(await readJson(req)));
      return;
    }
    if (is("POST", "/fs/read")) {
      send(res, 200, await workspace.read(await readJson(req)));
      return;
    }
    if (is("POST", "/fs/write")) {
      send(res, 200, await workspace.write(await readJson(req, MAX_FS_BODY_BYTES)));
      return;
    }
    if (is("POST", "/fs/delete")) {
      await workspace.delete(await readJson(req));
      res.writeHead(204).end();
      return;
    }
    if (is("POST", "/terminal/exec")) {
      send(res, 200, await execInWorkspace(workspace, cfg.display, await readJson(req)));
      return;
    }
    const known = ["/fs/list", "/fs/read", "/fs/write", "/fs/delete", "/terminal/exec", "/browser/policy", "/health", "/desktop/screenshot", "/desktop/cursor", "/desktop/input", "/browser/ensure"];
    throw known.includes(url.pathname) ? new HttpError(405, "METHOD_NOT_ALLOWED", `${method} not allowed on ${url.pathname}`) : new HttpError(404, "NOT_FOUND", "no such route");
  }

  const server = createServer((req, res) => {
    // Authentication precedes routing, so an unauthenticated caller cannot even learn which routes exist.
    if (!isAuthorized(req.headers.authorization, cfg.token)) {
      send(res, 401, { error: { code: "UNAUTHORIZED", message: "missing or invalid bearer token" } }, { "www-authenticate": "Bearer" });
      return;
    }
    route(req, res).catch((e: unknown) => {
      const { status, body, headers } = errorBody(e);
      if (!res.headersSent) send(res, status, body, headers);
      else res.destroy();
    });
  });

  server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
    const reject = (status: number, text: string, extra = ""): void => {
      socket.end(`HTTP/1.1 ${String(status)} ${text}\r\n${extra}Connection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (!isAuthorized(req.headers.authorization, cfg.token)) {
      reject(401, "Unauthorized", "WWW-Authenticate: Bearer\r\n");
      return;
    }
    if (new URL(req.url ?? "/", "http://env-agent").pathname !== "/browser/cdp") {
      reject(404, "Not Found");
      return;
    }
    browser.proxyUpgrade(req, socket, head).catch((e: unknown) => {
      if (e instanceof HttpError) reject(e.status, e.code);
      else socket.destroy();
    });
  });

  return server;
}
