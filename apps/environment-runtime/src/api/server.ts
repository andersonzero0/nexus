import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { z } from "zod";
import { ENV_RUNTIME_API_BASE, RuntimeEnvironmentCreateSchema, RuntimeStopSchema } from "@nexus/contracts";
import { RuntimeError } from "../errors.js";
import type { EventHub } from "../events/events.js";
import type { EnvironmentService } from "../lifecycle/service.js";
import type { ImageManager } from "../templates/images.js";

const MAX_BODY_BYTES = 64 * 1024;
const digest = (s: string): Buffer => createHash("sha256").update(s, "utf8").digest();

function isAuthorized(header: string | undefined, token: string): boolean {
  const provided = /^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "";
  return timingSafeEqual(digest(provided), digest(token)) && provided.length > 0;
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload), "cache-control": "no-store" }).end(payload);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new RuntimeError(413, "BODY_TOO_LARGE", "request body too large");
    chunks.push(c as Buffer);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RuntimeError(400, "INVALID_JSON", "request body is not valid JSON");
  }
}

export interface ApiDeps {
  readonly socketPath: string;
  readonly token: string;
  readonly service: EnvironmentService;
  readonly images: ImageManager;
  readonly hub: EventHub;
}

const idParam = z.uuid();

/**
 * HTTP over a Unix socket (mode 0600) with a bearer token. The routes below are the whole surface: every create goes
 * through `RuntimeEnvironmentCreateSchema` (strict), which has no field that reaches the container's HostConfig.
 */
export async function startApiServer(deps: ApiDeps): Promise<{ server: Server; close(): Promise<void> }> {
  mkdirSync(dirname(deps.socketPath), { recursive: true, mode: 0o700 });
  rmSync(deps.socketPath, { force: true });

  interface Reply {
    readonly status: number;
    readonly body?: unknown;
  }

  /** Returns the reply to send, or `undefined` when the handler already took over the response (SSE). */
  const route = async (req: IncomingMessage, res: ServerResponse): Promise<Reply | undefined> => {
    const url = new URL(req.url ?? "/", "http://runtime");
    const method = req.method ?? "GET";
    if (!url.pathname.startsWith(`${ENV_RUNTIME_API_BASE}/`)) throw new RuntimeError(404, "NOT_FOUND", "no such route");
    const parts = url.pathname.slice(ENV_RUNTIME_API_BASE.length + 1).split("/").filter(Boolean);
    const [root, id] = parts;
    const is = (m: string, ...segs: (string | null)[]): boolean => method === m && parts.length === segs.length && segs.every((s, i) => s === null || s === parts[i]);

    if (is("GET", "capacity")) return { status: 200, body: await deps.service.capacity() };
    if (is("GET", "events")) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": connected\n\n");
      const off = deps.hub.subscribe((e) => { res.write(`data: ${JSON.stringify(e)}\n\n`); });
      const beat = setInterval(() => { res.write(": keepalive\n\n"); }, 15_000);
      req.on("close", () => { clearInterval(beat); off(); });
      return undefined;
    }
    if (root === "templates" && id) {
      if (is("GET", "templates", null, "image")) return { status: 200, body: await deps.images.status(id) };
      if (is("POST", "templates", null, "image", "prepare")) {
        deps.images.prepare(id);
        return { status: 202 };
      }
    }
    if (is("POST", "environments")) return { status: 201, body: await deps.service.create(RuntimeEnvironmentCreateSchema.parse(await readJson(req))) };
    if (root === "environments" && id) {
      const envId = idParam.parse(id);
      if (is("POST", "environments", null, "start")) return { status: 200, body: { endpoints: await deps.service.start(envId) } };
      if (is("POST", "environments", null, "restart")) return { status: 200, body: { endpoints: await deps.service.restart(envId) } };
      if (is("POST", "environments", null, "recreate")) {
        const body = RuntimeEnvironmentCreateSchema.parse(await readJson(req));
        if (body.id !== envId) throw new RuntimeError(400, "ID_MISMATCH", "the body id must equal the path id");
        return { status: 200, body: await deps.service.recreate(body) };
      }
      if (is("POST", "environments", null, "stop")) {
        await deps.service.stop(envId, RuntimeStopSchema.parse((await readJson(req)) ?? {}).timeoutS);
        return { status: 204 };
      }
      if (is("DELETE", "environments", null)) {
        await deps.service.remove(envId);
        return { status: 204 };
      }
      if (is("GET", "environments", null, "status")) return { status: 200, body: await deps.service.status(envId) };
      if (is("GET", "environments", null, "stats")) return { status: 200, body: await deps.service.stats(envId) };
      if (is("GET", "environments", null, "logs")) {
        const tail = z.coerce.number().int().min(1).max(5000).default(500).parse(url.searchParams.get("tail") ?? undefined);
        return { status: 200, body: { lines: await deps.service.logs(envId, tail) } };
      }
    }
    throw new RuntimeError(404, "NOT_FOUND", "no such route");
  };

  const server = createServer((req, res) => {
    if (!isAuthorized(req.headers.authorization, deps.token)) {
      send(res, 401, { error: { code: "UNAUTHORIZED", message: "missing or invalid bearer token" } });
      return;
    }
    route(req, res)
      .then((reply) => {
        if (reply) send(res, reply.status, reply.body);
      })
      .catch((e: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (e instanceof RuntimeError) send(res, e.status, { error: { code: e.code, message: e.message, ...e.details } });
      else if (e instanceof z.ZodError) send(res, 400, { error: { code: "VALIDATION_FAILED", message: "request validation failed", issues: e.issues.map((i) => ({ path: i.path, message: i.message })) } });
      else send(res, 500, { error: { code: "INTERNAL", message: e instanceof Error ? e.message : "internal error" } });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(deps.socketPath, () => { resolve(); });
  });
  chmodSync(deps.socketPath, 0o600);
  return {
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => { resolve(); });
      }),
  };
}
