import { readFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { BridgeCapabilitiesResultSchema, BridgeHealthSchema, HOST_BRIDGE_API_BASE, HOST_BRIDGE_SOCKET_RELATIVE, HOST_BRIDGE_TOKEN_RELATIVE, type BridgeCapability, type BridgeHealth } from "@nexus/contracts";

/** The socket is absent, refused, timed out, or the token is unreadable: the host bridge is not serving. */
export class HostBridgeUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostBridgeUnreachableError";
  }
}

export interface HostBridgeClientOptions {
  readonly socketPath: string;
  /** A function is re-evaluated per request so a token created after this process started is picked up. */
  readonly token: string | (() => string);
  readonly timeoutMs?: number;
}

export interface BridgeReply {
  readonly status: number;
  readonly body: unknown;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

export function hostBridgeClientFromDataDir(dataDir: string): HostBridgeClient {
  const tokenPath = join(dataDir, HOST_BRIDGE_TOKEN_RELATIVE);
  return new HostBridgeClient({ socketPath: join(dataDir, HOST_BRIDGE_SOCKET_RELATIVE), token: () => readFileSync(tokenPath, "utf8").trim() });
}

/** Typed client for contracts/resource-adapters.md "Host Bridge API". It only ever talks to the bridge's Unix socket. */
export class HostBridgeClient {
  constructor(private readonly options: HostBridgeClientOptions) {}

  private bearer(): string {
    const { token } = this.options;
    try {
      return typeof token === "function" ? token() : token;
    } catch {
      throw new HostBridgeUnreachableError("the host bridge token is not readable (is the host bridge running?)");
    }
  }

  /** Raw call: any HTTP status is returned to the caller; only transport failures throw. */
  request(method: "GET" | "PUT" | "POST", path: string, body: unknown, timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS, signal?: AbortSignal): Promise<BridgeReply> {
    const bearer = this.bearer();
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request(
        {
          socketPath: this.options.socketPath,
          path: `${HOST_BRIDGE_API_BASE}${path}`,
          method,
          timeout: timeoutMs,
          ...(signal ? { signal } : {}),
          headers: { authorization: `Bearer ${bearer}`, ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > MAX_BODY_BYTES) {
              req.destroy(new HostBridgeUnreachableError("the host bridge answer is too large"));
              return;
            }
            chunks.push(c);
          });
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            try {
              resolve({ status: res.statusCode ?? 0, body: text ? (JSON.parse(text) as unknown) : undefined });
            } catch {
              reject(new HostBridgeUnreachableError("the host bridge answered with invalid JSON"));
            }
          });
          res.on("error", (e) => { reject(new HostBridgeUnreachableError(`the host bridge connection was lost: ${e.message}`)); });
        },
      );
      req.on("timeout", () => { req.destroy(new HostBridgeUnreachableError("the host bridge did not answer in time")); });
      req.on("error", (e) => {
        if (signal?.aborted) reject(e);
        else reject(e instanceof HostBridgeUnreachableError ? e : new HostBridgeUnreachableError(`the host bridge is not reachable: ${(e as NodeJS.ErrnoException).code ?? e.message}`));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  async health(): Promise<BridgeHealth> {
    const r = await this.request("GET", "/health", undefined, 3000);
    const parsed = BridgeHealthSchema.safeParse(r.body);
    if (r.status !== 200 || !parsed.success) throw new HostBridgeUnreachableError(r.status === 401 ? "the host bridge rejected the token" : "the host bridge is not healthy");
    return parsed.data;
  }

  async putCapabilities(capabilities: readonly BridgeCapability[]): Promise<{ revision: string; count: number }> {
    const r = await this.request("PUT", "/capabilities", { capabilities });
    const parsed = BridgeCapabilitiesResultSchema.safeParse(r.body);
    if (r.status !== 200 || !parsed.success) throw new HostBridgeUnreachableError("the host bridge refused the capability set");
    return parsed.data;
  }
}
