import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { z } from "zod";
import { BridgeCapabilitiesPutSchema, HOST_BRIDGE_API_BASE, type BridgeCapability, type BridgeHealth } from "@nexus/contracts";
import type { CapabilityStore } from "../capabilities.js";
import type { FolderCapability } from "../confinement/index.js";
import { BridgeError } from "../errors.js";
import { fsDelete, fsList, fsRead, fsWrite } from "../fs/operations.js";
import { execOnHost, type TerminalCapability } from "../terminal/exec.js";

/** Largest request: a 4 MB write in base64 plus the JSON envelope. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;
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
    if (size > MAX_BODY_BYTES) throw new BridgeError("HOST_TOO_LARGE", "request body too large");
    chunks.push(c as Buffer);
  }
  if (size === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BridgeError("VALIDATION_FAILED", "request body is not valid JSON");
  }
}

export interface ApiDeps {
  readonly socketPath: string;
  readonly token: string;
  readonly store: CapabilityStore;
}

const idParam = z.uuid();
const disabled = (): BridgeError => new BridgeError("HOST_CAPABILITY_DISABLED", "this host capability is not enabled (or was revoked)");

/**
 * HTTP over a Unix socket (mode 0600) with a bearer token only the control plane reads. The routes below are the whole
 * surface. Authority comes solely from the capability set the control plane pushed: an unknown resource id, or a resource
 * of the wrong type for the route, is `HOST_CAPABILITY_DISABLED`, and the scope inside the capability (root, mode,
 * commands, directories) is re-validated on EVERY call, whatever the caller already decided (defense in depth).
 */
export async function startApiServer(deps: ApiDeps): Promise<{ server: Server; close(): Promise<void> }> {
  mkdirSync(dirname(deps.socketPath), { recursive: true, mode: 0o700 });
  rmSync(deps.socketPath, { force: true });

  const capability = <T extends BridgeCapability["type"]>(id: string, type: T): Extract<BridgeCapability, { type: T }> => {
    const cap = deps.store.get(idParam.parse(id));
    if (!cap || cap.type !== type) throw disabled();
    return cap as Extract<BridgeCapability, { type: T }>;
  };

  const route = async (req: IncomingMessage): Promise<{ status: number; body?: unknown }> => {
    const url = new URL(req.url ?? "/", "http://bridge");
    const method = req.method ?? "GET";
    if (!url.pathname.startsWith(`${HOST_BRIDGE_API_BASE}/`)) throw new BridgeError("NOT_FOUND", "no such route");
    const parts = url.pathname.slice(HOST_BRIDGE_API_BASE.length + 1).split("/").filter(Boolean);
    const [root, id, action] = parts;
    const is = (m: string, n: number): boolean => method === m && parts.length === n;

    if (root === "health" && is("GET", 1)) {
      const health: BridgeHealth = { ready: true, capabilities: deps.store.ids(), revision: deps.store.revision };
      return { status: 200, body: health };
    }
    if (root === "capabilities" && is("PUT", 1)) {
      const body = BridgeCapabilitiesPutSchema.parse(await readJson(req));
      const revision = deps.store.replace(body.capabilities);
      return { status: 200, body: { revision, count: body.capabilities.length } };
    }
    if (root === "fs" && id && action && is("POST", 3)) {
      const cap: FolderCapability = capability(id, "host_filesystem");
      const body = await readJson(req);
      const op = deps.store.begin(cap.resourceId);
      try {
        switch (action) {
          case "list":
            return { status: 200, body: await fsList(cap, body) };
          case "read":
            return { status: 200, body: await fsRead(cap, body) };
          case "write":
            return { status: 200, body: await fsWrite(cap, body) };
          case "delete":
            await fsDelete(cap, body);
            return { status: 204 };
          default:
            throw new BridgeError("NOT_FOUND", "no such route");
        }
      } finally {
        op.end();
      }
    }
    if (root === "terminal" && id && action === "exec" && is("POST", 3)) {
      const cap: TerminalCapability = capability(id, "host_terminal");
      const body = await readJson(req);
      const op = deps.store.begin(cap.resourceId);
      try {
        return { status: 200, body: await execOnHost(cap, body, op.signal) };
      } finally {
        op.end();
      }
    }
    throw new BridgeError("NOT_FOUND", "no such route");
  };

  const server = createServer((req, res) => {
    if (!isAuthorized(req.headers.authorization, deps.token)) {
      send(res, 401, { error: { code: "UNAUTHORIZED", message: "missing or invalid bearer token" } });
      return;
    }
    route(req)
      .then((reply) => { send(res, reply.status, reply.body); })
      .catch((e: unknown) => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (e instanceof BridgeError) send(res, e.status, { error: { code: e.code, message: e.message } });
        else if (e instanceof z.ZodError) send(res, 400, { error: { code: "VALIDATION_FAILED", message: e.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; ").slice(0, 500) } });
        else send(res, 500, { error: { code: "INTERNAL", message: "internal error" } });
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
