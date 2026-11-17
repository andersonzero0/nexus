import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface AgentHit {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

/** A minimal env-agent: answers `/desktop/input` and `/health`, and records every request so tests can prove what ran. */
export class FakeEnvAgent {
  readonly hits: AgentHit[] = [];
  /** When set, `/desktop/input` answers 500 (an approved operation that runs and fails). */
  failInput = false;
  /** When set, `/desktop/input` is accepted but never answered until `releaseHung()` (an operation in flight). */
  hangInput = false;
  private readonly hung: ServerResponse[] = [];
  private server: Server | undefined;
  url = "";

  async start(): Promise<void> {
    this.server = createServer((req, res) => { this.handle(req, res); });
    await new Promise<void>((r) => { this.server?.listen(0, "127.0.0.1", r); });
    const addr = this.server.address();
    if (!addr || typeof addr === "string") throw new Error("no address");
    this.url = `http://127.0.0.1:${String(addr.port)}`;
  }

  /** Answers every hung request (so the server can close). */
  releaseHung(): void {
    for (const r of this.hung.splice(0)) r.writeHead(200, { "content-type": "application/json" }).end("{}");
  }

  async stop(): Promise<void> {
    this.releaseHung();
    await new Promise<void>((r) => { if (this.server) this.server.close(() => { r(); }); else r(); });
  }

  inputHits(): AgentHit[] {
    return this.hits.filter((h) => h.path === "/desktop/input");
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const path = req.url ?? "";
      this.hits.push({ method: req.method ?? "GET", path, body: raw ? (JSON.parse(raw) as unknown) : undefined });
      if (path === "/health") res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ready: true }));
      else if (path === "/desktop/input") {
        if (this.hangInput) {
          this.hung.push(res);
          return;
        }
        if (this.failInput) res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "input failed" } }));
        else res.writeHead(200, { "content-type": "application/json" }).end("{}");
      } else res.writeHead(404).end();
    });
  }
}
