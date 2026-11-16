import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { BROWSER_PROXY_PORT, ENV_RUNTIME_PORT_INTERNAL, type BrowserPolicy, type BrowserPolicyState } from "@nexus/contracts";
import { checkUrlRestrictions } from "@nexus/domain";

const MAX_BLOCKED_LOG = 50;
const HOP_BY_HOP = new Set(["connection", "proxy-connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
const CONNECT_TIMEOUT_MS = 15_000;

/**
 * Loopback forward proxy that Chromium is forced through. Because every network request of the browser (navigations,
 * redirect hops, subresources, popups, workers) reaches it as a fresh request, the grant restrictions are enforced
 * where nothing the page does can route around them. Playwright's `route()` cannot do this: it does not see redirect hops.
 * HTTPS is tunnelled with CONNECT, so decisions there are by host (which is all host globs need).
 */
export class FilterProxy {
  private policy: BrowserPolicy = {};
  private blockedLog: Array<{ url: string; reason: string; at: string }> = [];
  private readonly server: Server;
  /** The agent's own loopback ports are never reachable through the proxy, even for a grant with `allowInternal`. */
  private readonly protectedPorts: ReadonlySet<number>;

  constructor(cdpPort: number, now: () => number = Date.now) {
    this.now = now;
    this.protectedPorts = new Set([cdpPort, BROWSER_PROXY_PORT, ENV_RUNTIME_PORT_INTERNAL.envAgent]);
    this.server = createServer((req, res) => { this.plain(req, res); });
    this.server.on("connect", (req, socket: Socket, head) => { this.tunnel(req, socket, head); });
    this.server.on("clientError", (_e, socket) => { socket.destroy(); });
  }
  private readonly now: () => number;

  listen(port: number = BROWSER_PROXY_PORT, host = "127.0.0.1"): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, host, () => {
        const a = this.server.address();
        resolve(typeof a === "object" && a ? a.port : port);
      });
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.server.closeAllConnections();
      this.server.close(() => { resolve(); });
    });
  }

  /** Replaces the policy and clears the blocked-request log (each browser operation starts clean). */
  setPolicy(policy: BrowserPolicy): void {
    this.policy = policy;
    this.blockedLog = [];
  }

  state(): BrowserPolicyState {
    return { policy: this.policy, blocked: [...this.blockedLog] };
  }

  private verdict(rawUrl: string, port: number | undefined, hostname: string): { allowed: true } | { allowed: false; reason: string } {
    const isLoopbackName = hostname === "localhost" || hostname === "[::1]" || /^127\./.test(hostname);
    if (isLoopbackName && port !== undefined && this.protectedPorts.has(port)) return { allowed: false, reason: "this port belongs to the environment's control services" };
    return checkUrlRestrictions(rawUrl, this.policy);
  }

  private deny(url: string, reason: string): void {
    this.blockedLog.push({ url: url.slice(0, 500), reason, at: new Date(this.now()).toISOString() });
    if (this.blockedLog.length > MAX_BLOCKED_LOG) this.blockedLog.shift();
  }

  private plain(req: IncomingMessage, res: ServerResponse): void {
    let target: URL;
    try {
      target = new URL(req.url ?? "");
    } catch {
      res.writeHead(400).end("proxy requests must use an absolute URL");
      return;
    }
    const v = this.verdict(target.href, target.port ? Number(target.port) : undefined, target.hostname);
    if (!v.allowed) {
      this.deny(target.href, v.reason);
      res.writeHead(403, { "content-type": "text/plain" }).end(`Blocked by NEXUS: ${v.reason}`);
      return;
    }
    const headers: Record<string, string | string[] | undefined> = {};
    for (const [k, val] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k)) headers[k] = val;
    const upstream = httpRequest({ host: target.hostname.replace(/^\[|\]$/g, ""), port: target.port || 80, method: req.method, path: target.pathname + target.search, headers, timeout: CONNECT_TIMEOUT_MS }, (up) => {
      const out: Record<string, string | string[] | undefined> = {};
      for (const [k, val] of Object.entries(up.headers)) if (!HOP_BY_HOP.has(k)) out[k] = val;
      res.writeHead(up.statusCode ?? 502, out);
      up.pipe(res);
    });
    upstream.on("timeout", () => { upstream.destroy(); });
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502).end("upstream error"); else res.destroy(); });
    req.pipe(upstream);
  }

  private tunnel(req: IncomingMessage, client: Socket, head: Buffer): void {
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? "");
    if (!m) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const host = (m[1] ?? "").toLowerCase();
    const port = Number(m[2]);
    const v = this.verdict(`https://${host}${port === 443 ? "" : `:${String(port)}`}/`, port, host);
    if (!v.allowed) {
      this.deny(`${host}:${String(port)}`, v.reason);
      client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const upstream = connect({ host: host.replace(/^\[|\]$/g, ""), port, timeout: CONNECT_TIMEOUT_MS }, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("timeout", () => { upstream.destroy(); });
    upstream.on("error", () => { client.destroy(); });
    client.on("error", () => { upstream.destroy(); });
    client.on("close", () => { upstream.destroy(); });
  }
}
