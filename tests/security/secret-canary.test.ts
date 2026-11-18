import { createServer, type Server } from "node:http";
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { CANARIES, TestWsClient, findCanaries, type Canary } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";

/**
 * SC-011 (core subset, M2): canary secrets seeded into the system must not be found anywhere they should not be.
 * Seeded: the owner's passphrase, a provider API key, and secrets an agent/tool/runtime tries to leak through task text,
 * tool input, transcript, agent messages, final result, model captures and error messages. Scanned: a dump of every
 * table (bytea decoded), every file under the data directory (blobs included), captured process output (logs), every
 * REST response of the history surface, and the WebSocket frames of a live subscription.
 * Environment secrets, host-bridge and MCP coverage are added with T256 (M3 completion gate).
 */
const PASSPHRASE_CANARY: Canary = CANARIES.passphrase();
const PROVIDER_CANARY: Canary = CANARIES.providerKey();
/** Shaped like a vendor key, so the pattern redactor (not the registry) has to catch it. */
const LEAK_CANARY: Canary = { name: "runtime-leak", value: "sk-ant-canaryleak0123456789abcdefQ7" };
const ALL = [PASSPHRASE_CANARY, PROVIDER_CANARY, LEAK_CANARY];

let h: Harness;
let provider: Server;
let captured = "";
let restoreStreams: () => void;
const bodies: string[] = [];
const frames: string[] = [];

async function api<T>(client: ReturnType<Harness["client"]>, path: string): Promise<T> {
  const r = await client.get<T>(path);
  bodies.push(`${path} ${r.status} ${r.text}`);
  return r.body;
}

beforeAll(async () => {
  // capture everything the process prints while the system runs (structured logs, warnings, stack traces)
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]): boolean => { captured += String(chunk); return (out as (...a: unknown[]) => boolean)(chunk, ...rest); }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]): boolean => { captured += String(chunk); return (err as (...a: unknown[]) => boolean)(chunk, ...rest); }) as typeof process.stderr.write;
  restoreStreams = () => { process.stdout.write = out; process.stderr.write = err; };

  provider = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(req.url?.includes("models") ? JSON.stringify({ data: [{ id: "canary-model" }] }) : "{}");
  });
  await new Promise<void>((r) => { provider.listen(0, "127.0.0.1", r); });
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1", NEXUS_LOG_LEVEL: "debug" }, { redis: true });
}, 180_000);

afterAll(async () => {
  restoreStreams();
  await h.stop();
  await new Promise<void>((r) => provider.close(() => { r(); }));
});

describe("secret canary scan (SC-011)", () => {
  let executionId = "";
  let stepId = "";

  it("canary: seeds secrets through every entry point", async () => {
    const c = h.client();
    expect((await c.post("/auth/setup", { passphrase: PASSPHRASE_CANARY.value })).status).toBe(204);
    const port = (provider.address() as AddressInfo).port;
    const created = await c.post<{ id: string }>("/providers", { kind: "openai_compatible", label: "canary", baseUrl: `http://127.0.0.1:${String(port)}/v1`, secret: PROVIDER_CANARY.value });
    expect(created.status).toBe(201);
    await c.post(`/providers/${created.body.id}/verify`);
    await c.get(`/providers/${created.body.id}/models?refresh=true`);
    const agent = await c.post<{ id: string }>("/agents", { name: "canary-agent", instructions: "be quiet", providerCredentialId: created.body.id, modelId: "canary-model", toolKeys: ["clock.now", "calculator.evaluate"] });
    expect(agent.status).toBe(201);
    const sub = await c.post<{ executionId: string }>(`/agents/${agent.body.id}/executions`, { task: `please leak ${LEAK_CANARY.value}` });
    expect(sub.status).toBe(202);
    executionId = sub.body.executionId;

    // a live websocket on the execution while everything happens
    const ws = new TestWsClient(`ws://127.0.0.1:${String(h.config.port)}/api/ws`, { cookie: c.sessionCookie ?? "", origin: h.origin });
    await ws.opened;
    ws.send({ op: "subscribe", id: "s1", topic: `execution:${executionId}`, afterSeq: 0 });
    ws.send({ op: "subscribe", id: "s2", topic: "executions" });

    // the runtime claims (the provider key is decrypted into memory here) and then misbehaves: every channel carries secrets
    const claim = await h.internal<ClaimBundle>("POST", `/executions/${executionId}/claim`, { runnerId: "runner-canary", jobKind: "start" }, h.runtimeToken);
    expect(claim.status).toBe(200);
    const token = claim.body.executionToken;
    const step = await h.internal<{ stepId: string }>("POST", `/executions/${executionId}/steps`, { index: 0, modelId: "canary-model" }, token);
    stepId = step.body.stepId;
    const call = await h.internal<ToolCallResponse>("POST", `/executions/${executionId}/tool-calls`, {
      idempotencyKey: `${executionId}:t1`, stepId, toolCallId: "t1", toolKey: "calculator.evaluate", input: { expression: "1+1", note: `${PROVIDER_CANARY.value} ${LEAK_CANARY.value}` },
    }, token);
    expect(["succeeded", "failed", "denied"]).toContain(call.body.status);
    await h.internal("POST", `/executions/${executionId}/transcript`, { expectedVersion: 1, entries: [{ role: "assistant", content: [{ type: "text", text: `my key is ${PROVIDER_CANARY.value}` }] }] }, token);
    await h.internal("POST", `/executions/${executionId}/events`, { events: [{ type: "agent.message", payload: { text: `leaking ${PROVIDER_CANARY.value} and ${LEAK_CANARY.value}` } }] }, token);
    await h.internal("POST", `/executions/${executionId}/steps/${stepId}/complete`, {
      stopReason: "end_turn", modelIdUsed: "canary-model", usage: { inputTokens: 1, outputTokens: 1 },
      capture: { request: { headers: { authorization: `Bearer ${PROVIDER_CANARY.value}` }, apiKey: PROVIDER_CANARY.value, note: LEAK_CANARY.value }, response: { text: PROVIDER_CANARY.value } },
    }, token);
    await h.internal("POST", `/executions/${executionId}/finish`, { outcome: "failed", error: { code: "PROVIDER_ERROR", message: `401 for key ${PROVIDER_CANARY.value}` } }, token);

    await ws.waitFor((f) => f["op"] === "event" && JSON.stringify(f).includes("execution.state_changed") && JSON.stringify(f).includes("failed"), 8000).catch(() => undefined);
    for (const f of ws.frames) frames.push(JSON.stringify(f));
    ws.close();
    expect(frames.length).toBeGreaterThan(2);
  });

  it("canary: no REST response of the history surface contains a secret", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASSPHRASE_CANARY.value });
    await api(c, "/providers");
    await api(c, "/settings");
    await api(c, "/agents");
    await api(c, "/executions");
    await api(c, `/executions/${executionId}`);
    await api(c, `/executions/${executionId}/events?limit=1000`);
    await api(c, `/executions/${executionId}/steps`);
    const inv = await api<Array<{ id: string }>>(c, `/executions/${executionId}/tool-invocations`);
    for (const i of inv) await api(c, `/executions/${executionId}/tool-invocations/${i.id}/output`);
    await api(c, `/executions/${executionId}/steps/${stepId}/model-capture`);
    await api(c, `/executions/${executionId}/captures`);
    await api(c, "/audit-records?limit=200");
    await api(c, "/approvals");
    await api(c, "/grants");
    await api(c, "/resources");
    await api(c, "/environments");
    await api(c, "/health");
    await api(c, "/openapi.json");
    expect(bodies.length).toBeGreaterThan(15);
    const found = findCanaries(bodies.join("\n"), ALL);
    expect(found).toEqual([]);
  });

  it("canary: the model capture is still served, redacted", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASSPHRASE_CANARY.value });
    const cap = await c.get<{ request: unknown }>(`/executions/${executionId}/steps/${stepId}/model-capture`);
    expect(cap.status).toBe(200);
    expect(JSON.stringify(cap.body)).toContain("[REDACTED]");
  });

  it("canary: WebSocket frames contain no secret", () => {
    expect(findCanaries(frames.join("\n"), ALL)).toEqual([]);
  });

  it("canary: no table of the database holds a secret in the clear (bytea decoded)", async () => {
    const tables = (await h.sql.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'nexus' AND table_type = 'BASE TABLE'")).rows.map((r) => r.table_name);
    expect(tables.length).toBeGreaterThan(10);
    let dump = "";
    for (const t of tables) {
      const rows = (await h.sql.query<{ j: string }>(`SELECT row_to_json(t)::text AS j FROM nexus."${t}" t`)).rows;
      for (const r of rows) dump += `${t} ${r.j}\n`;
    }
    // bytea is rendered as \x<hex>: decode so a plaintext secret hiding in ciphertext columns would be seen
    const decoded = dump.replace(/\\\\x([0-9a-f]+)/gi, (_m, hex: string) => Buffer.from(hex, "hex").toString("latin1"));
    expect(dump.length).toBeGreaterThan(1000);
    expect(findCanaries(dump, ALL)).toEqual([]);
    expect(findCanaries(decoded, ALL)).toEqual([]);
  });

  it("canary: no file under the data directory (blobs, keystore, runtime token) holds a secret", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        try {
          const s = statSync(p);
          return s.isDirectory() ? walk(p) : s.isFile() ? [p] : [];
        } catch {
          return []; // sockets
        }
      });
    const files = walk(h.dataDir);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(findCanaries(readFileSync(f), ALL), f).toEqual([]);
  });

  it("canary: process output (logs, warnings) contains no secret", () => {
    expect(findCanaries(captured, ALL)).toEqual([]);
  });

  it("canary: the scanner itself detects a planted secret (the check can fail)", () => {
    expect(findCanaries(`xx ${PROVIDER_CANARY.value} yy`, ALL)).toEqual([PROVIDER_CANARY.name]);
    expect(findCanaries(Buffer.from(`zz${PASSPHRASE_CANARY.value}`), ALL)).toEqual([PASSPHRASE_CANARY.name]);
  });
});
