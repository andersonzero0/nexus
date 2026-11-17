import { request, type IncomingMessage } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  CapacityInsufficientSchema,
  ENV_RUNTIME_API_BASE,
  ENV_RUNTIME_SOCKET_RELATIVE,
  ENV_RUNTIME_TOKEN_RELATIVE,
  EnvRuntimeEventSchema,
  RuntimeCapacitySchema,
  RuntimeCreatedSchema,
  RuntimeImageStatusSchema,
  RuntimeLogsSchema,
  RuntimeStartedSchema,
  RuntimeStatsSchema,
  RuntimeStatusSchema,
  type CapacityInsufficient,
  type EnvEndpoints,
  type EnvRuntimeEvent,
  type RuntimeCapacity,
  type RuntimeCreated,
  type RuntimeEnvironmentCreate,
  type RuntimeImageStatus,
  type RuntimeStats,
  type RuntimeStatus,
} from "@nexus/contracts";

/** Every failure of a call to the environment runtime. `code` is the runtime's stable code, or a client-side one. */
export class RuntimeClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "RuntimeClientError";
  }
}

/** `409 CAPACITY_INSUFFICIENT { requested, available }`. */
export class RuntimeCapacityError extends RuntimeClientError {
  constructor(
    message: string,
    readonly capacity: CapacityInsufficient,
  ) {
    super(409, "CAPACITY_INSUFFICIENT", message, { ...capacity });
    this.name = "RuntimeCapacityError";
  }
}

/** `424 TEMPLATE_UNAVAILABLE`: unknown template or its image is not built. */
export class RuntimeTemplateUnavailableError extends RuntimeClientError {
  constructor(message: string) {
    super(424, "TEMPLATE_UNAVAILABLE", message);
    this.name = "RuntimeTemplateUnavailableError";
  }
}

/** The socket is absent, refused, or timed out: the runtime process is not serving. */
export class RuntimeUnreachableError extends RuntimeClientError {
  constructor(message: string) {
    super(502, "RUNTIME_UNREACHABLE", message);
    this.name = "RuntimeUnreachableError";
  }
}

export interface RuntimeClientOptions {
  readonly socketPath: string;
  /** Bearer token. A function is re-evaluated per request so a rotated token file is picked up. */
  readonly token: string | (() => string);
  /** Default per-request deadline. */
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
/** `start`/`restart` wait for the env-agent health probe (up to 90 s, contract §A) so they get a longer deadline. */
const START_TIMEOUT_MS = 110_000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const ErrorBodySchema = z.object({ error: z.object({ code: z.string(), message: z.string() }).loose() });

/** Resolves the socket and token from `$NEXUS_DATA` (the files the runtime writes on boot). */
export function runtimeClientFromDataDir(dataDir: string, timeoutMs?: number): RuntimeClient {
  const tokenPath = join(dataDir, ENV_RUNTIME_TOKEN_RELATIVE);
  return new RuntimeClient({
    socketPath: join(dataDir, ENV_RUNTIME_SOCKET_RELATIVE),
    token: () => readFileSync(tokenPath, "utf8").trim(),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

/** Typed client for contracts/environment-runtime.md §A. Responses are validated; nothing here can alter container invariants. */
export class RuntimeClient {
  constructor(private readonly options: RuntimeClientOptions) {}

  private bearer(): string {
    const { token } = this.options;
    try {
      return typeof token === "function" ? token() : token;
    } catch {
      throw new RuntimeUnreachableError("environment runtime token is not readable (is the runtime running?)");
    }
  }

  private call(method: string, path: string, body: unknown, timeoutMs: number): Promise<{ status: number; json: unknown }> {
    const bearer = this.bearer();
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request(
        {
          socketPath: this.options.socketPath,
          path: `${ENV_RUNTIME_API_BASE}${path}`,
          method,
          timeout: timeoutMs,
          headers: { authorization: `Bearer ${bearer}`, ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > MAX_BODY_BYTES) {
              req.destroy(new RuntimeUnreachableError("environment runtime response too large"));
              return;
            }
            chunks.push(c);
          });
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            try {
              resolve({ status: res.statusCode ?? 0, json: text ? (JSON.parse(text) as unknown) : undefined });
            } catch {
              reject(new RuntimeClientError(res.statusCode ?? 502, "RUNTIME_BAD_RESPONSE", "environment runtime returned invalid JSON"));
            }
          });
          res.on("error", (e) => {
            reject(new RuntimeUnreachableError(`environment runtime connection lost: ${e.message}`));
          });
        },
      );
      req.on("timeout", () => {
        req.destroy(new RuntimeUnreachableError(`environment runtime did not answer ${method} ${path} within ${String(timeoutMs)} ms`));
      });
      req.on("error", (e) => {
        reject(e instanceof RuntimeClientError ? e : new RuntimeUnreachableError(`environment runtime unreachable: ${e.message}`));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  private static toError(status: number, json: unknown): RuntimeClientError {
    const parsed = ErrorBodySchema.safeParse(json);
    if (!parsed.success) return new RuntimeClientError(status, "RUNTIME_ERROR", `environment runtime answered ${String(status)}`);
    const { code, message, ...rest } = parsed.data.error;
    if (status === 409 && code === "CAPACITY_INSUFFICIENT") {
      const cap = CapacityInsufficientSchema.safeParse(rest);
      if (cap.success) return new RuntimeCapacityError(message, cap.data);
    }
    if (status === 424 || code === "TEMPLATE_UNAVAILABLE") return new RuntimeTemplateUnavailableError(message);
    return new RuntimeClientError(status, code, message, rest);
  }

  private async typed<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown, timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS): Promise<T> {
    const { status, json } = await this.call(method, path, body, timeoutMs);
    if (status < 200 || status >= 300) throw RuntimeClient.toError(status, json);
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new RuntimeClientError(502, "RUNTIME_BAD_RESPONSE", `unexpected response from ${method} ${path}`);
    return parsed.data;
  }

  private async untyped(method: string, path: string, body?: unknown, timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS): Promise<void> {
    const { status, json } = await this.call(method, path, body, timeoutMs);
    if (status < 200 || status >= 300) throw RuntimeClient.toError(status, json);
  }

  capacity(): Promise<RuntimeCapacity> {
    return this.typed(RuntimeCapacitySchema, "GET", "/capacity");
  }
  imageStatus(templateKey: string): Promise<RuntimeImageStatus> {
    return this.typed(RuntimeImageStatusSchema, "GET", `/templates/${encodeURIComponent(templateKey)}/image`);
  }
  /** Starts a build in the background; progress arrives as `image_progress` events. */
  prepareImage(templateKey: string): Promise<void> {
    return this.untyped("POST", `/templates/${encodeURIComponent(templateKey)}/image/prepare`);
  }
  createEnvironment(input: RuntimeEnvironmentCreate): Promise<RuntimeCreated> {
    return this.typed(RuntimeCreatedSchema, "POST", "/environments", input);
  }
  /** Replaces the STOPPED container with one built from the new parameters; network and volume are kept. */
  recreateEnvironment(input: RuntimeEnvironmentCreate): Promise<RuntimeCreated> {
    return this.typed(RuntimeCreatedSchema, "POST", `/environments/${input.id}/recreate`, input, 60_000);
  }
  async start(id: string): Promise<EnvEndpoints> {
    return (await this.typed(RuntimeStartedSchema, "POST", `/environments/${id}/start`, undefined, START_TIMEOUT_MS)).endpoints;
  }
  stop(id: string, timeoutS = 20): Promise<void> {
    return this.untyped("POST", `/environments/${id}/stop`, { timeoutS }, (timeoutS + 15) * 1000);
  }
  async restart(id: string): Promise<EnvEndpoints> {
    return (await this.typed(RuntimeStartedSchema, "POST", `/environments/${id}/restart`, undefined, START_TIMEOUT_MS)).endpoints;
  }
  remove(id: string): Promise<void> {
    return this.untyped("DELETE", `/environments/${id}`, undefined, 60_000);
  }
  status(id: string): Promise<RuntimeStatus> {
    return this.typed(RuntimeStatusSchema, "GET", `/environments/${id}/status`);
  }
  stats(id: string): Promise<RuntimeStats> {
    return this.typed(RuntimeStatsSchema, "GET", `/environments/${id}/stats`);
  }
  async logs(id: string, tail = 500): Promise<string[]> {
    return (await this.typed(RuntimeLogsSchema, "GET", `/environments/${id}/logs?tail=${String(tail)}`)).lines;
  }

  /**
   * Subscribes to `GET /events` (SSE). Reconnects with a capped backoff until the returned function is called; a
   * malformed frame is skipped, never fatal. `onState` reports connection health so callers can resync after a gap.
   */
  subscribe(onEvent: (e: EnvRuntimeEvent) => void, onState: (state: "connected" | "disconnected") => void = () => undefined): () => void {
    let closed = false;
    let current: ReturnType<typeof request> | undefined;
    let delay = 500;
    let timer: NodeJS.Timeout | undefined;

    const connect = (): void => {
      if (closed) return;
      let bearer: string;
      try {
        bearer = this.bearer();
      } catch {
        schedule();
        return;
      }
      const req = request({ socketPath: this.options.socketPath, path: `${ENV_RUNTIME_API_BASE}/events`, method: "GET", headers: { authorization: `Bearer ${bearer}`, accept: "text/event-stream" } }, (res: IncomingMessage) => {
        if (res.statusCode !== 200) {
          res.resume();
          schedule();
          return;
        }
        delay = 500;
        onState("connected");
        let buffer = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buffer += chunk;
          if (buffer.length > MAX_BODY_BYTES) {
            req.destroy();
            return;
          }
          let idx: number;
          while ((idx = buffer.indexOf("\n\n")) >= 0) {
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const data = frame.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
            if (!data) continue;
            try {
              const parsed = EnvRuntimeEventSchema.safeParse(JSON.parse(data));
              if (parsed.success) onEvent(parsed.data);
            } catch {
              // skip malformed frame
            }
          }
        });
        res.on("end", () => {
          onState("disconnected");
          schedule();
        });
        res.on("error", () => {
          onState("disconnected");
          schedule();
        });
      });
      current = req;
      req.on("error", () => {
        onState("disconnected");
        schedule();
      });
      req.end();
    };

    const schedule = (): void => {
      if (closed || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        connect();
      }, delay);
      timer.unref();
      delay = Math.min(delay * 2, 10_000);
    };

    connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      current?.destroy();
    };
  }
}
