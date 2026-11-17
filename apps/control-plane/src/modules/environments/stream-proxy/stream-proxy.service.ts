import { request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { SESSION_COOKIE, type StreamMode, type StreamQuality, type StreamSession } from "@nexus/contracts";
import { eq } from "drizzle-orm";
import { WebSocket, WebSocketServer } from "ws";
import { checkHostAndOrigin } from "../../../common/origin-csrf.guard.js";
import { parseCookies } from "../../../common/cookies.js";
import { NexusError } from "../../../common/errors.js";
import { CONFIG, type NexusConfig } from "../../../infra/config/config.js";
import { DATABASE, type Database } from "../../../infra/db/client.js";
import { userSettings } from "../../../infra/db/schema/index.js";
import { AuthService, type SessionInfo } from "../../auth/auth.service.js";
import { LeasesService } from "../../leases/leases.service.js";
import { EnvironmentsService } from "../environments.service.js";
import { SelkiesAuth, basicAuth, type SelkiesTarget } from "./selkies-auth.js";
import { applyStreamQuality } from "./stream-quality.js";
import { StreamTokenStore } from "./stream-tokens.js";

export const STREAM_COOKIE = "nexus_stream";
/** Selkies closes with 4029 when the same client reconnects too fast; handshakes per environment are spaced (S2). */
export const HANDSHAKE_SPACING_MS = 2100;
const UPSTREAM_TIMEOUT_MS = 15_000;
const MAX_WS_PAYLOAD = 32 * 1024 * 1024;

const PATH = /^\/api\/environments\/([0-9a-f-]{36})\/stream\/(view|control)(\/[^?]*)?(\?.*)?$/i;
const STRIP_REQUEST_HEADERS = new Set(["cookie", "authorization", "selkies-authorization", "origin", "referer", "host", "connection", "upgrade", "content-length", "transfer-encoding", "proxy-authorization"]);
const STRIP_RESPONSE_HEADERS = new Set(["set-cookie", "connection", "keep-alive", "transfer-encoding", "www-authenticate"]);
/** The stream page shares the control plane's origin; this keeps whatever it loads from reaching other hosts or framing us. */
const STREAM_CSP = "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src 'self' ws: wss: blob: data:; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'";

/** Text of a `ws` message (`Buffer | ArrayBuffer | Buffer[]`). */
function rawText(d: Buffer | ArrayBuffer | Buffer[]): string {
  if (Buffer.isBuffer(d)) return d.toString("utf8");
  return Buffer.concat(Array.isArray(d) ? d : [Buffer.from(d)]).toString("utf8");
}

export interface ParsedStreamUrl {
  readonly environmentId: string;
  readonly mode: StreamMode;
  /** Validated path + query to request from Selkies; undefined when the path is not acceptable. */
  readonly rest: string | undefined;
}

/**
 * The only upstream paths the browser-facing proxy forwards: exactly what the stock Selkies dashboard requests (read from
 * the image: `index.html`, `selkies-core.js`, its static assets, the Opus codec, `/api/status` for the streaming mode, and
 * the `/api/websockets` stream). Everything else - tokens, files, sessions, switch, recording, TURN credentials, the
 * gamepad database, anything a future Selkies release adds - is refused by default.
 */
const ALLOWED_UPSTREAM: readonly RegExp[] = [
  /^\/$/,
  /^\/(index\.html|selkies-core\.js|manifest\.json|favicon\.ico|icon\.png|icon-512\.png|selkies\.svg)$/,
  /^\/assets\/[A-Za-z0-9._-]+$/,
  /^\/codecs\/libopus-wasm\/[A-Za-z0-9._-]+$/,
  /^\/api\/(websockets|status)$/,
];

/**
 * Only a plain absolute path is acceptable: no backslashes (the URL parser treats `\` as `/`, so `/\evil.com` would
 * change the host), no encoded slashes/backslashes/dots, no dot segments, no control characters, never `//`.
 */
export function safeUpstreamPath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  for (const ch of path) {
    const code = ch.charCodeAt(0);
    if (ch === "\\" || code <= 0x1f || code === 0x7f) return false;
  }
  // Percent-encoding could spell a name differently from how the allowlist sees it (`/api/%74okens`), and the Selkies
  // client needs none, so it is refused outright. Empty segments (`//`) are refused anywhere.
  if (path.includes("%") || path.includes("//")) return false;
  if (path.split("/").some((seg) => seg === "." || seg === "..")) return false;
  return ALLOWED_UPSTREAM.some((re) => re.test(path));
}

export function parseStreamUrl(url: string | undefined): ParsedStreamUrl | undefined {
  const m = PATH.exec(url ?? "");
  if (!m) return undefined;
  const query = new URLSearchParams(m[4] ?? "");
  // Credentials the browser might carry in the URL are never forwarded: the proxy chooses the Selkies token itself.
  query.delete("token");
  query.delete("nexus_token");
  const qs = query.toString();
  const path = m[3] ?? "/";
  return { environmentId: (m[1] ?? "").toLowerCase(), mode: m[2]?.toLowerCase() as StreamMode, rest: safeUpstreamPath(path) ? `${path}${qs ? `?${qs}` : ""}` : undefined };
}

@Injectable()
export class StreamProxyService implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly tokens = new StreamTokenStore();
  private readonly selkies = new SelkiesAuth();
  private readonly nextHandshake = new Map<string, number>();
  private readonly live = new Map<string, Set<WebSocket>>();
  private wss: WebSocketServer | undefined;

  constructor(
    @Inject(HttpAdapterHost) private readonly adapterHost: HttpAdapterHost,
    @Inject(CONFIG) private readonly config: NexusConfig,
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(EnvironmentsService) private readonly environments: EnvironmentsService,
    @Inject(LeasesService) private readonly leases: LeasesService,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.adapterHost.httpAdapter.getHttpServer() as Server;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (!parseStreamUrl(req.url)) return; // other upgrade handlers own other paths
      void this.upgrade(req, socket, head).catch(() => { socket.destroy(); });
    });
  }

  onApplicationShutdown(): void {
    for (const set of this.live.values()) for (const ws of set) ws.close(1001, "server restarting");
    this.wss?.close();
  }

  // ---- sessions -------------------------------------------------------------------------------------------------

  async quality(ownerId: string): Promise<StreamQuality> {
    const row = (await this.db.select({ q: userSettings.monitoringQuality }).from(userSettings).where(eq(userSettings.ownerId, ownerId)).limit(1))[0];
    return (row?.q ?? "balanced") as StreamQuality;
  }

  /** `control` is only possible while the user holds the take-control lease on the environment's desktop (FR-049). */
  async createSession(ownerId: string, sessionId: string, environmentId: string, mode: StreamMode): Promise<StreamSession> {
    const access = await this.environments.streamAccess(ownerId, environmentId);
    if (mode === "control") await this.requireControlLease(access.desktopResourceId);
    const t = this.tokens.issue({ environmentId, ownerId, sessionId, mode });
    return { streamPath: `/api/environments/${environmentId}/stream/${mode}/`, token: t.token, expiresAt: t.expiresAt.toISOString(), quality: await this.quality(ownerId) };
  }

  private async requireControlLease(desktopResourceId: string | null): Promise<void> {
    const holder = desktopResourceId ? await this.leases.holderOf(desktopResourceId) : undefined;
    if (holder?.holderKind !== "user_control") throw new NexusError("RESOURCE_UNAVAILABLE", "Take control of the desktop before opening a control stream", { status: 409 });
  }

  /** The user handed control back (or the environment stopped): control streams end and the controller token dies. */
  async endControl(ownerId: string, environmentId: string): Promise<void> {
    this.tokens.revoke(environmentId, "control");
    for (const ws of this.live.get(`${environmentId}:control`) ?? []) ws.close(4403, "control ended");
    const access = await this.environments.streamAccess(ownerId, environmentId).catch(() => undefined);
    if (access) await this.selkies.revokeControl(this.target(environmentId, access)).catch(() => undefined);
  }

  private target(environmentId: string, a: { streamUrl: string; password: string; masterToken: string; generation: string }): SelkiesTarget {
    return { environmentId, streamUrl: a.streamUrl, password: a.password, masterToken: a.masterToken, generation: a.generation };
  }

  // ---- shared checks ----------------------------------------------------------------------------------------------

  private async authorize(req: IncomingMessage, parsed: ParsedStreamUrl): Promise<{ session: SessionInfo; access: Awaited<ReturnType<EnvironmentsService["streamAccess"]>> } | { status: number }> {
    try {
      checkHostAndOrigin(this.config, req.headers.host, req.headers.origin);
    } catch {
      return { status: 403 };
    }
    const cookies = parseCookies(req.headers.cookie);
    const session = await this.auth.validate(cookies[SESSION_COOKIE]).catch(() => null);
    if (!session) return { status: 401 };
    const url = new URL(req.url ?? "/", "http://localhost");
    const presented = cookies[STREAM_COOKIE] ?? url.searchParams.get("nexus_token") ?? undefined;
    const ok = this.tokens.verify(presented, { environmentId: parsed.environmentId, sessionId: session.sessionId, mode: parsed.mode });
    if (ok?.ownerId !== session.ownerId) return { status: 403 };
    try {
      const access = await this.environments.streamAccess(session.ownerId, parsed.environmentId);
      if (parsed.mode === "control") await this.requireControlLease(access.desktopResourceId);
      return { session, access };
    } catch (e) {
      return { status: e instanceof NexusError ? e.status : 502 };
    }
  }

  // ---- HTTP -------------------------------------------------------------------------------------------------------

  async proxyHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsed = parseStreamUrl(req.url);
    if (!parsed) {
      res.writeHead(404).end();
      return;
    }
    if (parsed.rest === undefined) {
      res.writeHead(400).end();
      return;
    }
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD" }).end();
      return;
    }
    const a = await this.authorize(req, parsed);
    if ("status" in a) {
      res.writeHead(a.status).end();
      return;
    }
    // Build the upstream request from the fixed host: the validated path is never resolved as a URL reference.
    const base = new URL(a.access.streamUrl);
    const target = new URL(`${base.origin}${parsed.rest}`);
    if (target.host !== base.host) {
      res.writeHead(400).end();
      return;
    }
    const headers: Record<string, string | string[]> = { authorization: basicAuth(a.access.password) };
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !STRIP_REQUEST_HEADERS.has(k)) headers[k] = v;
    const up = httpRequest({ host: target.hostname, port: target.port, path: target.pathname + target.search, method, headers, timeout: UPSTREAM_TIMEOUT_MS }, (ur) => {
      const out: Record<string, string | string[]> = { "cache-control": "no-store", "x-frame-options": "SAMEORIGIN", "cross-origin-resource-policy": "same-origin", "referrer-policy": "no-referrer" };
      for (const [k, v] of Object.entries(ur.headers)) if (v !== undefined && !STRIP_RESPONSE_HEADERS.has(k) && k !== "cache-control") out[k] = v;
      // Keep Selkies' own CSP when it sends one; otherwise apply ours.
      if (!("content-security-policy" in out)) out["content-security-policy"] = STREAM_CSP;
      res.writeHead(ur.statusCode ?? 502, out);
      ur.pipe(res);
    });
    up.on("timeout", () => { up.destroy(); });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); });
    up.end();
  }

  // ---- WebSocket --------------------------------------------------------------------------------------------------

  private reject(socket: Duplex, status: number): void {
    socket.end(`HTTP/1.1 ${String(status)} ${status === 401 ? "Unauthorized" : status === 403 ? "Forbidden" : "Error"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  private async gate(environmentId: string): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextHandshake.get(environmentId) ?? 0);
    this.nextHandshake.set(environmentId, at + HANDSHAKE_SPACING_MS);
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const parsed = parseStreamUrl(req.url);
    const wss = this.wss;
    if (!parsed || !wss || parsed.rest === undefined) {
      socket.destroy();
      return;
    }
    const a = await this.authorize(req, parsed);
    if ("status" in a) {
      this.reject(socket, a.status);
      return;
    }
    const target = this.target(parsed.environmentId, a.access);
    const quality = await this.quality(a.session.ownerId);
    const selkiesToken = await this.selkies.tokenFor(target, parsed.mode);
    await this.gate(parsed.environmentId);
    const base = new URL(a.access.streamUrl);
    const path = new URL(`${base.origin}${parsed.rest}`);
    if (path.host !== base.host) {
      this.reject(socket, 400);
      return;
    }
    path.searchParams.set("token", selkiesToken);
    const upstream = new WebSocket(`${base.origin.replace(/^http/, "ws")}${path.pathname}${path.search}`, ["selkies"], { headers: { authorization: basicAuth(a.access.password) }, handshakeTimeout: UPSTREAM_TIMEOUT_MS, maxPayload: MAX_WS_PAYLOAD });
    upstream.once("unexpected-response", (_q, r) => {
      r.resume();
      this.reject(socket, r.statusCode === 401 || r.statusCode === 403 ? 403 : 502);
    });
    upstream.once("error", () => { if (!socket.destroyed) this.reject(socket, 502); });
    upstream.once("open", () => {
      wss.handleUpgrade(req, socket, head, (client) => {
        const key = `${parsed.environmentId}:${parsed.mode}`;
        let set = this.live.get(key);
        if (!set) this.live.set(key, (set = new Set()));
        set.add(client);
        client.on("message", (d, bin) => {
          if (upstream.readyState !== WebSocket.OPEN) return;
          // Encoder preferences follow the user's monitoring quality, not whatever the stock client defaults to.
          const forced = bin ? undefined : applyStreamQuality(rawText(d), quality);
          if (forced !== undefined) upstream.send(forced);
          else upstream.send(d, { binary: bin });
        });
        upstream.on("message", (d, bin) => { if (client.readyState === WebSocket.OPEN) client.send(d, { binary: bin }); });
        const done = (): void => {
          set.delete(client);
          if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) client.close();
          if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.close();
        };
        client.on("close", done);
        upstream.on("close", done);
        client.on("error", done);
        upstream.on("error", done);
      });
    });
  }

  /** Number of open browser streams (FR-050 accounting: no stream, no upstream socket, no encoding). */
  openStreams(environmentId?: string): number {
    let n = 0;
    for (const [k, set] of this.live) if (environmentId === undefined || k.startsWith(`${environmentId}:`)) n += set.size;
    return n;
  }

  /** Liveness for the monitor: is a browser stream to this (owned) environment connected through the proxy right now? */
  async status(ownerId: string, environmentId: string): Promise<{ connected: boolean }> {
    await this.environments.streamAccess(ownerId, environmentId);
    return { connected: this.openStreams(environmentId) > 0 };
  }
}
