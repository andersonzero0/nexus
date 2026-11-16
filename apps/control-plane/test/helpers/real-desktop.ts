import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { callEnvAgent } from "../../src/modules/adapters/env-agent.http.js";

export const DESKTOP_IMAGE = "nexus-desktop-linux:1.0.0";

export const desktopImageBuilt = ((): boolean => {
  try {
    execFileSync("docker", ["image", "inspect", DESKTOP_IMAGE], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const docker = (...args: string[]): string => execFileSync("docker", args, { encoding: "utf8" }).trim();

export interface RealDesktop {
  readonly name: string;
  readonly envAgentUrl: string;
  readonly token: string;
  readonly streamPassword: string;
  readonly masterToken: string;
  /** Docker bridge gateway = how the container reaches services on the test host. */
  readonly hostIp: string;
  stop(): void;
}

/** Boots the real desktop image with the container hardening of contracts/environment-runtime.md §A (no runtime involved). */
export async function startRealDesktop(extraHosts: readonly string[] = []): Promise<RealDesktop> {
  const hostIp = docker("network", "inspect", "bridge", "-f", "{{(index .IPAM.Config 0).Gateway}}");
  const token = randomBytes(24).toString("base64url");
  const streamPassword = randomBytes(12).toString("base64url");
  const masterToken = randomBytes(24).toString("base64url");
  const name = `nexus-test-desktop-${randomBytes(4).toString("hex")}`;
  const env = ["PUID=1000", "PGID=1000", "CUSTOM_USER=nexus", `PASSWORD=${streamPassword}`, `SELKIES_MASTER_TOKEN=${masterToken}`, `NEXUS_ENV_AGENT_TOKEN=${token}`, "HARDEN_DESKTOP=true", "CHROMIUM_FLAGS=--no-sandbox", "SELKIES_MANUAL_WIDTH=1280", "SELKIES_MANUAL_HEIGHT=720", "SELKIES_IS_MANUAL_RESOLUTION_MODE=true"];
  const caps = ["CHOWN", "SETUID", "SETGID", "DAC_OVERRIDE", "FOWNER", "KILL", "SETFCAP", "FSETID"].flatMap((c) => ["--cap-add", c]);
  docker("run", "-d", "--name", name, "--cap-drop", "ALL", ...caps, "--security-opt", "no-new-privileges", "--shm-size", "1g", "--memory", "3g", "--cpus", "2", ...extraHosts.flatMap((h) => ["--add-host", `${h}:${hostIp}`]), ...env.flatMap((e) => ["-e", e]), DESKTOP_IMAGE);
  const ip = docker("inspect", name, "-f", "{{.NetworkSettings.Networks.bridge.IPAddress}}");
  const envAgentUrl = `http://${ip}:7801`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const r = await callEnvAgent(envAgentUrl, token, "GET", "/health", undefined, 3000);
      if (r.status === 200 && (JSON.parse(r.body.toString("utf8")) as { ready?: boolean }).ready) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) {
      docker("rm", "-f", name);
      throw new Error("real desktop did not become healthy");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { name, envAgentUrl, token, streamPassword, masterToken, hostIp, stop: () => { try { docker("rm", "-f", "-v", name); } catch { /* already gone */ } } };
}

export interface Fixture {
  readonly port: number;
  /** `host + path` of every request the fixture server received. */
  readonly hits: string[];
  close(): Promise<void>;
}

/** A web server on the test host that pages in the real browser load (reached via host aliases from `extraHosts`). */
export async function startFixtureServer(): Promise<Fixture> {
  const hits: string[] = [];
  let port = 0;
  const bad = (p: string): string => `http://forbidden.example:${String(port)}${p}`;
  const page = (body: string, title = "Fixture"): string => `<!doctype html><title>${title}</title>${body}`;
  const routes: Record<string, (host: string) => { status?: number; headers?: Record<string, string>; body: string }> = {
    "/": () => ({ body: page(`<h1 id=h>Hello fixture</h1><a id=lnk href="/page2">next</a><input id=name><select id=sel><option value=a>A</option><option value=b>B</option></select><button id=btn onclick="document.getElementById('out').textContent='clicked'">Go</button><div id=out></div>`) }),
    "/page2": () => ({ body: page("<p>Page two</p>", "Two") }),
    "/redir": () => ({ status: 302, headers: { location: bad("/hit-redirect") }, body: "" }),
    "/loc": () => ({ body: page(`<script>location=${JSON.stringify(bad("/hit-location"))}</script>`) }),
    "/sub": () => ({ body: page(`<img src="${bad("/hit-img")}"><iframe src="${bad("/hit-frame")}"></iframe><script>fetch(${JSON.stringify(bad("/hit-fetch"))}).catch(()=>{});var s=document.createElement('script');s.src=${JSON.stringify(bad("/hit-script.js"))};document.head.appendChild(s)</script>`) }),
    "/popup": () => ({ body: page(`<button id=pop onclick="window.open(${JSON.stringify(bad("/hit-popup"))})">pop</button>`) }),
    "/meta": () => ({ body: page(`<meta http-equiv=refresh content="0;url=${bad("/hit-meta")}">`) }),
    "/link": () => ({ body: page(`<a id=out href="${bad("/hit-link")}">leave</a>`) }),
    "/file": () => ({ body: page(`<script>location="file:///etc/hostname"</script>`) }),
    "/data": () => ({ body: page(`<script>location="data:text/html,<title>pwned</title>"</script>`) }),
  };
  const server: Server = createServer((req, res) => {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    const path = req.url ?? "/";
    hits.push(`${host}${path}`);
    const route = routes[path.split("?")[0] ?? "/"];
    if (!route) {
      res.writeHead(404).end("not found");
      return;
    }
    const r = route(host);
    res.writeHead(r.status ?? 200, { "content-type": "text/html; charset=utf-8", ...(r.headers ?? {}) }).end(r.body);
  });
  await new Promise<void>((r) => { server.listen(0, "0.0.0.0", r); });
  const addr = server.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
  return { port, hits, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => { r(); }); }) };
}
