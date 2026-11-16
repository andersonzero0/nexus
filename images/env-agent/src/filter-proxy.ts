import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { lookup } from "node:dns/promises";
import { connect, isIP, type Socket } from "node:net";
import { BROWSER_PROXY_PORT, ENV_RUNTIME_PORT_INTERNAL, type BrowserPolicy, type BrowserPolicyState } from "@nexus/contracts";
import { checkUrlRestrictions, isInternalHost } from "@nexus/domain";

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

  /** True for any spelling of the local machine: 127/8, 0.0.0.0/8, ::, ::1 and their IPv4-mapped forms. */
  private static isLocalAddress(addr: string): boolean {
    const a = addr.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a)?.[1];
    const v4 = mapped ?? (isIP(a) === 4 ? a : undefined);
    if (v4) {
      const first = Number(v4.split(".")[0]);
      return first === 127 || first === 0;
    }
    return a === "::" || a === "::1" || /^(0:){7}[01]$/.test(a) || /^::ffff:7f/.test(a) || /^::ffff:0:/.test(a);
  }

  /**
   * Decides on the RESOLVED address, not on how the host was spelled (`0x7f.1`, `2130706433`, `[::ffff:127.0.0.1]`,
   * `localhost.`, a DNS name pointing at 127.0.0.1 …), and returns the address to connect to so the connection cannot be
   * re-pointed after the check (no DNS rebinding window).
   */
  private async decide(rawUrl: string): Promise<{ allowed: true; address: string; port: number } | { allowed: false; reason: string }> {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: "not a valid URL" };
    }
    const byName = checkUrlRestrictions(url.href, this.policy);
    if (!byName.allowed) return byName;
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    const bare = url.hostname.replace(/^\[|\]$/g, "");
    let addrs: string[];
    try {
      addrs = isIP(bare) ? [bare] : (await lookup(bare, { all: true, order: "verbatim" })).map((a) => a.address);
    } catch {
      return { allowed: false, reason: `host ${url.hostname} could not be resolved` };
    }
    const first = addrs[0];
    if (first === undefined) return { allowed: false, reason: `host ${url.hostname} did not resolve` };
    for (const a of addrs) {
      if (FilterProxy.isLocalAddress(a) && this.protectedPorts.has(port)) return { allowed: false, reason: "this port belongs to the environment's control services" };
      if (this.policy.allowInternal !== true && isInternalHost(isIP(a) === 6 ? `[${a}]` : a)) return { allowed: false, reason: `host ${url.hostname} resolves to an internal address; this grant does not allow internal hosts` };
    }
    return { allowed: true, address: first, port };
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
    if (target.protocol !== "http:") {
      res.writeHead(400).end("only http: may be proxied this way");
      return;
    }
    let gone = false;
    // Attached before the async decision: a client that errors or leaves meanwhile must never become an unhandled 'error'.
    req.on("error", () => { gone = true; });
    res.on("error", () => { gone = true; });
    res.on("close", () => { gone = true; });
    this.decide(target.href).then((v) => {
      if (gone) return;
      if (!v.allowed) {
        this.deny(target.href, v.reason);
        res.writeHead(403, { "content-type": "text/plain" }).end(`Blocked by NEXUS: ${v.reason}`);
        return;
      }
      const headers: Record<string, string | string[] | undefined> = {};
      for (const [k, val] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k)) headers[k] = val;
      // Connect to the address that was checked; the Host header still carries the name the page used.
      const upstream = httpRequest({ host: v.address, port: v.port, method: req.method, path: target.pathname + target.search, headers, timeout: CONNECT_TIMEOUT_MS }, (up) => {
        const out: Record<string, string | string[] | undefined> = {};
        for (const [k, val] of Object.entries(up.headers)) if (!HOP_BY_HOP.has(k)) out[k] = val;
        res.writeHead(up.statusCode ?? 502, out);
        up.pipe(res);
      });
      upstream.on("timeout", () => { upstream.destroy(); });
      upstream.on("error", () => { if (!res.headersSent) res.writeHead(502).end("upstream error"); else res.destroy(); });
      res.on("close", () => { upstream.destroy(); });
      req.pipe(upstream);
    }).catch(() => { if (!gone && !res.headersSent) res.writeHead(502).end(); });
  }

  private tunnel(req: IncomingMessage, client: Socket, head: Buffer): void {
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? "");
    if (!m) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const port = Number(m[2]);
    if (port < 1 || port > 65535) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    let gone = false;
    let upstream: Socket | undefined;
    // Attached before the async decision: a client that errors or leaves meanwhile must never become an unhandled 'error'.
    client.on("error", () => { gone = true; upstream?.destroy(); });
    client.on("close", () => { gone = true; upstream?.destroy(); });
    // The URL parser canonicalizes every spelling of an address (hex/octal/decimal IPv4, IPv4-mapped IPv6 …).
    this.decide(`https://${m[1] ?? ""}:${String(port)}/`).then((v) => {
      if (gone) return;
      if (!v.allowed) {
        this.deny(`${m[1] ?? ""}:${String(port)}`, v.reason);
        client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const up = connect({ host: v.address, port: v.port, timeout: CONNECT_TIMEOUT_MS }, () => {
        if (gone) {
          up.destroy();
          return;
        }
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) up.write(head);
        up.pipe(client);
        client.pipe(up);
      });
      upstream = up;
      up.on("timeout", () => { up.destroy(); });
      up.on("error", () => { client.destroy(); });
    }).catch(() => { client.destroy(); });
  }
}
