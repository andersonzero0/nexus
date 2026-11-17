import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { ENV_RUNTIME_SOCKET_RELATIVE, ENV_RUNTIME_TOKEN_RELATIVE, type EnvRuntimeEvent } from "@nexus/contracts";

export interface FakeRuntimeBehavior {
  /** When set, `POST /environments` answers 409 CAPACITY_INSUFFICIENT. */
  capacityShort: boolean;
  /** When set, `start` answers 504 HEALTH_TIMEOUT. */
  startFails: boolean;
  /** Delay before `start` answers. */
  startDelayMs: number;
}

interface FakeEnv {
  id: string;
  secrets: { envAgentToken: string; streamPassword: string; streamMasterToken: string };
  state: "created" | "running" | "exited";
  params?: { cpuCores: number; memoryMb: number; resolution: unknown };
}

/** A scriptable stand-in for apps/environment-runtime, served on the real socket/token paths under `$NEXUS_DATA`. */
export class FakeRuntime {
  readonly behavior: FakeRuntimeBehavior = { capacityShort: false, startFails: false, startDelayMs: 0 };
  readonly envs = new Map<string, FakeEnv>();
  readonly calls: string[] = [];
  /** When set, `start` reports these endpoints (e.g. a real container started by the test). */
  endpoints: { envAgentUrl: string; streamUrl: string } = { envAgentUrl: "http://172.30.0.2:7801", streamUrl: "http://172.30.0.2:3000" };
  readonly images = new Map<string, { status: string; digest?: string }>([["linux-desktop", { status: "missing" }]]);
  private server: Server | undefined;
  private readonly sse = new Set<ServerResponse>();
  private readonly token = "f".repeat(43);

  constructor(private readonly dataDir: string) {}

  async start(): Promise<void> {
    mkdirSync(join(this.dataDir, "run"), { recursive: true });
    mkdirSync(join(this.dataDir, "secrets"), { recursive: true });
    writeFileSync(join(this.dataDir, ENV_RUNTIME_TOKEN_RELATIVE), this.token, { mode: 0o600 });
    const socket = join(this.dataDir, ENV_RUNTIME_SOCKET_RELATIVE);
    rmSync(socket, { force: true });
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        this.handle(req.method ?? "GET", (req.url ?? "").replace(/^\/v1/, ""), req.headers.authorization, Buffer.concat(chunks).toString("utf8"), res);
      });
    });
    await new Promise<void>((r) => { this.server?.listen(socket, r); });
  }

  async stop(): Promise<void> {
    for (const r of this.sse) r.end();
    await new Promise<void>((r) => { if (this.server) this.server.close(() => { r(); }); else r(); });
  }

  /** Waits until the control plane has subscribed to `/events` (it reconnects with a backoff after the runtime appears). */
  async untilSubscribed(timeoutMs = 15_000): Promise<void> {
    for (let t = 0; t < timeoutMs; t += 50) {
      if (this.sse.size > 0) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("the control plane never subscribed to the fake runtime's events");
  }

  emit(e: EnvRuntimeEvent): void {
    for (const r of this.sse) r.write(`data: ${JSON.stringify(e)}\n\n`);
  }

  private send(res: ServerResponse, status: number, body?: unknown): boolean {
    if (body === undefined) res.writeHead(status).end();
    else res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    return true;
  }

  private handle(method: string, path: string, auth: string | undefined, raw: string, res: ServerResponse): boolean {
    if (auth !== `Bearer ${this.token}`) return this.send(res, 401, { error: { code: "UNAUTHORIZED", message: "no" } });
    this.calls.push(`${method} ${path}`);
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    let m: RegExpExecArray | null;
    if (method === "GET" && path === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": hello\n\n");
      this.sse.add(res);
      res.on("close", () => this.sse.delete(res));
      return true;
    }
    if (method === "GET" && (m = /^\/templates\/([^/]+)\/image$/.exec(path))) return this.send(res, 200, this.images.get(m[1] ?? "") ?? { status: "missing" });
    if (method === "POST" && (m = /^\/templates\/([^/]+)\/image\/prepare$/.exec(path))) {
      this.images.set(m[1] ?? "", { status: "building" });
      return this.send(res, 202);
    }
    if (method === "POST" && path === "/environments") {
      if (this.behavior.capacityShort) return this.send(res, 409, { error: { code: "CAPACITY_INSUFFICIENT", message: "not enough", requested: { cpuCores: body["cpuCores"], memoryMb: body["memoryMb"] }, available: { cpuCores: 1, memoryMb: 512 } } });
      const id = body["id"] as string;
      this.envs.set(id, { id, secrets: body["secrets"] as FakeEnv["secrets"], state: "created" });
      return this.send(res, 201, { containerId: "c".repeat(64), networkId: "n".repeat(64) });
    }
    if (method === "POST" && (m = /^\/environments\/([^/]+)\/recreate$/.exec(path))) {
      const env = this.envs.get(m[1] ?? "");
      if (!env) return this.send(res, 404, { error: { code: "NOT_FOUND", message: "no env" } });
      if (env.state === "running") return this.send(res, 409, { error: { code: "NOT_STOPPED", message: "stop first" } });
      if (this.behavior.capacityShort) return this.send(res, 409, { error: { code: "CAPACITY_INSUFFICIENT", message: "not enough", requested: { cpuCores: body["cpuCores"], memoryMb: body["memoryMb"] }, available: { cpuCores: 1, memoryMb: 512 } } });
      env.params = { cpuCores: body["cpuCores"] as number, memoryMb: body["memoryMb"] as number, resolution: body["resolution"] };
      return this.send(res, 200, { containerId: "d".repeat(64), networkId: "n".repeat(64) });
    }
    if ((m = /^\/environments\/([^/]+)\/(start|stop|restart|status|stats|logs)$/.exec(path)) || (m = /^\/environments\/([^/]+)\/logs\?tail=\d+$/.exec(path))) {
      const env = this.envs.get(m[1] ?? "");
      const action = m[2] ?? "logs";
      if (!env) return this.send(res, action === "status" ? 200 : 404, action === "status" ? { state: "missing" } : { error: { code: "NOT_FOUND", message: "no env" } });
      if (action === "start") {
        setTimeout(() => {
          if (this.behavior.startFails) return this.send(res, 504, { error: { code: "HEALTH_TIMEOUT", message: "env-agent was not ready" } });
          env.state = "running";
          this.send(res, 200, { endpoints: this.endpoints });
        }, this.behavior.startDelayMs);
        return true;
      }
      if (action === "stop") {
        env.state = "exited";
        return this.send(res, 204);
      }
      if (action === "restart") {
        env.state = "running";
        return this.send(res, 200, { endpoints: this.endpoints });
      }
      if (action === "status") return this.send(res, 200, { state: env.state });
      if (action === "stats") return this.send(res, 200, { cpuPercent: 3.5, memoryBytes: 1_000_000, memoryLimitBytes: 4_000_000_000, at: new Date().toISOString() });
      return this.send(res, 200, { lines: [`boot ok token=${env.secrets.envAgentToken}`, `login pass ${env.secrets.streamPassword}`, "ready"] });
    }
    if (method === "DELETE" && (m = /^\/environments\/([^/]+)$/.exec(path))) {
      this.envs.delete(m[1] ?? "");
      return this.send(res, 204);
    }
    return this.send(res, 404, { error: { code: "NOT_FOUND", message: `${method} ${path}` } });
  }
}
