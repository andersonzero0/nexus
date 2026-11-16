import { request } from "node:http";

export interface AgentResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: Buffer;
}

const MAX_BYTES = 16 * 1024 * 1024;

/** Authenticated call to an env-agent. Bounded in time and size; the token never leaves this function. */
export function callEnvAgent(baseUrl: string, token: string, method: "GET" | "POST" | "PUT", path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<AgentResponse> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const url = new URL(path, baseUrl);
    const req = request(
      { host: url.hostname, port: url.port, path: url.pathname + url.search, method, timeout: timeoutMs, headers: { authorization: `Bearer ${token}`, ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) } },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) req.destroy(new Error("env-agent response too large"));
          else chunks.push(c);
        });
        res.on("end", () => { resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }); });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => { req.destroy(new Error(`env-agent did not answer ${path} within ${String(timeoutMs)} ms`)); });
    req.on("error", reject);
    signal?.addEventListener("abort", () => { req.destroy(new Error("aborted")); }, { once: true });
    if (payload) req.write(payload);
    req.end();
  });
}
