import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { INTERNAL_API_BASE, INTERNAL_SOCKET_RELATIVE, PROBLEM_CONTENT_TYPE, type ErrorCode, type Problem } from "@nexus/contracts";
import { DomainError } from "@nexus/domain";
import { ZodError } from "zod";
import { NexusError } from "../../common/errors.js";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { RUNTIME_SERVICE_TOKEN } from "../../infra/runtime-token.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import { GatewayService } from "../gateway/gateway.service.js";
import { assertInternalRoutesAllowed } from "./allowlist.js";
import { ReminderService } from "../executions/reminder.service.js";
import { PromptTestsService } from "../prompt/prompt-tests.service.js";
import { InboxService } from "../conversations/inbox.service.js";
import { buildInternalRoutes, type InternalRouteDef } from "./routes.js";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const sha = (s: string): Buffer => createHash("sha256").update(s).digest();

interface Compiled {
  readonly def: InternalRouteDef;
  readonly regex: RegExp;
  readonly names: string[];
}

function compile(def: InternalRouteDef): Compiled {
  const names: string[] = [];
  const pattern = def.path.replace(/:([A-Za-z]+)/g, (_m, n: string) => {
    names.push(n);
    return "([^/]+)";
  });
  return { def, regex: new RegExp(`^${pattern}$`), names };
}

/**
 * Internal API (T097): HTTP over a Unix socket (mode 0600) at `$NEXUS_DATA/run/control-plane-internal.sock`.
 * Not reachable from the network or the browser. A hand-rolled router over a closed route table keeps this surface
 * tiny and auditable; anything not in the table is a 404.
 */
@Injectable()
export class InternalApiServer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger("InternalApi");
  private server: Server | undefined;
  readonly routes: Compiled[];
  readonly socketPath: string;

  constructor(
    @Inject(CONFIG) private readonly config: NexusConfig,
    @Inject(RUNTIME_SERVICE_TOKEN) private readonly serviceToken: string,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(GatewayService) gateway: GatewayService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(InboxService) inbox: InboxService,
    @Inject(PromptTestsService) private readonly promptTests: PromptTestsService,
    @Inject(ReminderService) reminders: ReminderService,
  ) {
    const defs = buildInternalRoutes(lifecycle, gateway, inbox, promptTests, reminders);
    assertInternalRoutesAllowed(defs);
    this.routes = defs.map(compile);
    this.socketPath = join(config.dataDir, INTERNAL_SOCKET_RELATIVE);
  }

  routeIds(): string[] {
    return this.routes.map((r) => r.def.id);
  }

  async onApplicationBootstrap(): Promise<void> {
    mkdirSync(dirname(this.socketPath), { recursive: true, mode: 0o700 });
    chmodSync(dirname(this.socketPath), 0o700);
    if (existsSync(this.socketPath)) rmSync(this.socketPath, { force: true });
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    // a stuck client must not hold sockets forever
    this.server.requestTimeout = 120_000;
    await new Promise<void>((resolve, reject) => {
      this.server?.once("error", reject);
      this.server?.listen(this.socketPath, () => {
        chmodSync(this.socketPath, 0o600);
        resolve();
      });
    });
  }

  async onApplicationShutdown(): Promise<void> {
    const s = this.server;
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => { resolve(); }));
    rmSync(this.socketPath, { force: true });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? "/", "http://internal");
      if (!url.pathname.startsWith(`${INTERNAL_API_BASE}/`)) { this.send(res, 404, this.problem("NOT_FOUND", 404, "Not found")); return; }
      const path = url.pathname.slice(INTERNAL_API_BASE.length);
      const method = req.method ?? "GET";
      let matched: { c: Compiled; params: Record<string, string> } | undefined;
      let pathMatched = false;
      for (const c of this.routes) {
        const m = c.regex.exec(path);
        if (!m) continue;
        pathMatched = true;
        if (c.def.method !== method) continue;
        matched = { c, params: Object.fromEntries(c.names.map((n, i) => [n, m[i + 1] ?? ""])) };
        break;
      }
      if (!matched) { this.send(res, pathMatched ? 405 : 404, this.problem("NOT_FOUND", pathMatched ? 405 : 404, pathMatched ? "Method not allowed" : "Not found")); return; }

      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
      let execution = null;
      if (matched.c.def.auth === "service") {
        if (!token || !timingSafeEqual(sha(token), sha(this.serviceToken))) { this.send(res, 401, this.problem("UNAUTHENTICATED", 401, "Invalid runtime service token")); return; }
      } else if (matched.c.def.auth === "prompt_test") {
        await this.promptTests.authenticate(matched.params["id"] ?? "", token);
      } else {
        execution = await this.lifecycle.authenticate(matched.params["id"] ?? "", token);
      }
      const body = method === "GET" ? undefined : await this.readJson(req);
      const result = await matched.c.def.handle({ params: matched.params, body, execution });
      if (result.status === 204 || result.body === undefined) {
        res.writeHead(result.status).end();
        return;
      }
      this.send(res, result.status, result.body);
    } catch (e) {
      const { status, problem } = this.toProblem(e);
      this.send(res, status, problem, PROBLEM_CONTENT_TYPE);
    }
  }

  private readJson(req: IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY_BYTES) {
          reject(new NexusError("VALIDATION_FAILED", "Request body too large", { status: 413 }));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        if (chunks.length === 0) { resolve({}); return; }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          reject(new NexusError("VALIDATION_FAILED", "Body is not valid JSON"));
        }
      });
      req.on("error", reject);
    });
  }

  private problem(code: ErrorCode, status: number, detail: string): Problem {
    return { type: `urn:nexus:error:${code.toLowerCase()}`, title: detail, status, code, detail };
  }

  private toProblem(raw: unknown): { status: number; problem: Problem } {
    const e = raw instanceof DomainError ? new NexusError(raw.code, raw.message, raw.context ? { context: raw.context } : {}) : raw;
    if (e instanceof NexusError) {
      const problem: Problem = {
        ...this.problem(e.code, e.status, e.message),
        ...(e.options.issues ? { issues: e.options.issues } : {}),
        ...(e.options.context ? { context: e.options.context } : {}),
      };
      return { status: e.status, problem: this.redaction.redactJson(problem) };
    }
    if (e instanceof ZodError) return { status: 500, problem: this.problem("INTERNAL_ERROR", 500, "Internal error") };
    this.logger.error(this.redaction.redact(e instanceof Error ? (e.stack ?? e.message) : String(e)));
    return { status: 500, problem: this.problem("INTERNAL_ERROR", 500, "Internal error") };
  }

  private send(res: ServerResponse, status: number, body: unknown, contentType = "application/json"): void {
    if (res.headersSent) return;
    res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" }).end(JSON.stringify(body));
  }
}
