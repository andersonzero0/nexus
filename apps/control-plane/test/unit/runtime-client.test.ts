import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RuntimeCapacityError, RuntimeClient, RuntimeClientError, RuntimeTemplateUnavailableError, RuntimeUnreachableError, runtimeClientFromDataDir } from "../../src/modules/environments/runtime.client.js";

const TOKEN = "t".repeat(43);
let dir: string;
let server: Server | undefined;
let handler: (req: IncomingMessage, res: ServerResponse, body: string) => void;

const listen = async (): Promise<RuntimeClient> => {
  const socketPath = join(dir, "rt.sock");
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "no" } }));
        return;
      }
      handler(req, res, Buffer.concat(chunks).toString("utf8"));
    });
  });
  server = srv;
  await new Promise<void>((r) => { srv.listen(socketPath, r); });
  return new RuntimeClient({ socketPath, token: TOKEN, timeoutMs: 1500 });
};
const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nexus-rtc-"));
});
afterEach(async () => {
  const s = server;
  await new Promise<void>((r) => {
    if (s) s.close(() => { r(); });
    else r();
  });
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("RuntimeClient", () => {
  it("sends the bearer token, prefixes /v1, and parses typed responses", async () => {
    const seen: string[] = [];
    handler = (req, res) => {
      seen.push(`${req.method ?? ""} ${req.url ?? ""}`);
      if (req.url === "/v1/capacity") json(res, 200, { cpuCoresTotal: 8, cpuCoresReserved: 2, memoryMbTotal: 16000, memoryMbAvailable: 9000, memoryMbReserved: 4096 });
      else if (req.url === "/v1/templates/linux-desktop/image") json(res, 200, { status: "ready", digest: "sha256:abc" });
      else if (req.url?.endsWith("/start")) json(res, 200, { endpoints: { envAgentUrl: "http://172.20.0.2:7801", streamUrl: "http://172.20.0.2:3000" } });
      else if (req.url?.endsWith("/logs?tail=10")) json(res, 200, { lines: ["a", "b"] });
      else res.writeHead(204).end();
    };
    const c = await listen();
    expect((await c.capacity()).cpuCoresReserved).toBe(2);
    expect(await c.imageStatus("linux-desktop")).toEqual({ status: "ready", digest: "sha256:abc" });
    expect((await c.start("11111111-1111-4111-8111-111111111111")).envAgentUrl).toBe("http://172.20.0.2:7801");
    expect(await c.logs("11111111-1111-4111-8111-111111111111", 10)).toEqual(["a", "b"]);
    await c.stop("11111111-1111-4111-8111-111111111111", 5);
    await c.remove("11111111-1111-4111-8111-111111111111");
    expect(seen).toContain("DELETE /v1/environments/11111111-1111-4111-8111-111111111111");
  });

  it("maps 409 CAPACITY_INSUFFICIENT to a RuntimeCapacityError carrying requested/available", async () => {
    handler = (_req, res) => {
      json(res, 409, { error: { code: "CAPACITY_INSUFFICIENT", message: "not enough memory", requested: { cpuCores: 2, memoryMb: 4096 }, available: { cpuCores: 1, memoryMb: 1024 } } });
    };
    const c = await listen();
    const err = await c.createEnvironment({ id: "11111111-1111-4111-8111-111111111111", templateKey: "linux-desktop", cpuCores: 2, memoryMb: 4096, secrets: { envAgentToken: "a".repeat(20), streamPassword: "b".repeat(14), streamMasterToken: "c".repeat(20) } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RuntimeCapacityError);
    expect((err as RuntimeCapacityError).capacity).toEqual({ requested: { cpuCores: 2, memoryMb: 4096 }, available: { cpuCores: 1, memoryMb: 1024 } });
  });

  it("maps 424 to RuntimeTemplateUnavailableError and other errors to RuntimeClientError with the runtime code", async () => {
    handler = (req, res) => {
      if (req.url?.includes("/templates/")) json(res, 424, { error: { code: "TEMPLATE_UNAVAILABLE", message: "image missing" } });
      else json(res, 404, { error: { code: "NOT_FOUND", message: "no such environment" } });
    };
    const c = await listen();
    await expect(c.prepareImage("x")).rejects.toBeInstanceOf(RuntimeTemplateUnavailableError);
    await expect(c.status("11111111-1111-4111-8111-111111111111")).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("rejects a response that does not match the contract and one that is not JSON", async () => {
    handler = (req, res) => {
      if (req.url === "/v1/capacity") json(res, 200, { cpuCoresTotal: "many" });
      else res.writeHead(200, { "content-type": "application/json" }).end("<html>");
    };
    const c = await listen();
    await expect(c.capacity()).rejects.toMatchObject({ code: "RUNTIME_BAD_RESPONSE" });
    await expect(c.imageStatus("t")).rejects.toMatchObject({ code: "RUNTIME_BAD_RESPONSE" });
  });

  it("reports a missing socket, a wrong token and a stalled runtime as typed errors", async () => {
    const missing = new RuntimeClient({ socketPath: join(dir, "nope.sock"), token: TOKEN, timeoutMs: 500 });
    await expect(missing.capacity()).rejects.toBeInstanceOf(RuntimeUnreachableError);

    handler = () => undefined; // never answers
    const c = await listen();
    const bad = new RuntimeClient({ socketPath: join(dir, "rt.sock"), token: "w".repeat(43), timeoutMs: 500 });
    await expect(bad.capacity()).rejects.toMatchObject({ status: 401, code: "UNAUTHORIZED" });
    await expect(c.capacity()).rejects.toBeInstanceOf(RuntimeUnreachableError);
    expect(RuntimeUnreachableError.prototype).toBeInstanceOf(RuntimeClientError);
  });

  it("reads the token file lazily from $NEXUS_DATA and fails typed when it is absent", async () => {
    mkdirSync(join(dir, "secrets"), { recursive: true });
    mkdirSync(join(dir, "run"), { recursive: true });
    const c = runtimeClientFromDataDir(dir, 500);
    await expect(c.capacity()).rejects.toBeInstanceOf(RuntimeUnreachableError);
    writeFileSync(join(dir, "secrets", "env-runtime.token"), `${TOKEN}\n`);
    await expect(c.capacity()).rejects.toBeInstanceOf(RuntimeUnreachableError); // token ok, socket still absent
  });

  it("streams SSE events, skips malformed frames and reconnects after the stream drops", async () => {
    let connections = 0;
    handler = (_req, res) => {
      connections++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ environmentId: "e1", kind: "started" })}\n\n`);
      res.write("data: {not json\n\n");
      res.write(`data: ${JSON.stringify({ environmentId: "e1", kind: "bogus" })}\n\n`);
      res.write(`data: ${JSON.stringify({ environmentId: null, kind: "image_progress", detail: { status: "ready" } })}\n\n`);
      if (connections === 1) setTimeout(() => res.end(), 50);
    };
    const c = await listen();
    const got: string[] = [];
    const states: string[] = [];
    const off = c.subscribe((e) => got.push(e.kind), (s) => states.push(s));
    await new Promise<void>((resolve, reject) => {
      const t0 = Date.now();
      const i = setInterval(() => {
        if (got.length >= 4) { clearInterval(i); resolve(); }
        else if (Date.now() - t0 > 5000) { clearInterval(i); reject(new Error(`timeout, got ${got.join(",")}`)); }
      }, 20);
    });
    off();
    expect(got.slice(0, 4)).toEqual(["started", "image_progress", "started", "image_progress"]);
    expect(states).toContain("disconnected");
    expect(connections).toBeGreaterThanOrEqual(2);
  });
});
