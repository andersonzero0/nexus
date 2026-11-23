import { createServer, type Server } from "node:http";
import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { CANARIES, TestWsClient, findCanaries, seedRunningDesktopEnvironment, startTestMcpServer, type Canary, type TestMcpServer } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// the same module instance the control plane loads, so the trace context manager is shared
import { initOtlpTracing, initTelemetry, type OtlpConfig, type OtlpHandle } from "../../packages/telemetry/dist/index.js";
import { CRYPTO, type CryptoService } from "../../apps/control-plane/src/infra/crypto/crypto.service.js";
import { REDACTOR } from "../../apps/control-plane/src/infra/redaction/redaction.module.js";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";
import { startHostBridge, type RunningBridge } from "../../apps/host-bridge/src/runtime.js";

/**
 * SC-011 (core subset, M2): canary secrets seeded into the system must not be found anywhere they should not be.
 * Seeded: the owner's passphrase, a provider API key, and secrets an agent/tool/runtime tries to leak through task text,
 * tool input, transcript, agent messages, final result, model captures and error messages. Scanned: a dump of every
 * table (bytea decoded), every file under the data directory (blobs included), captured process output (logs), every
 * REST response of the history surface, and the WebSocket frames of a live subscription.
 * T256 (M3 completion gate): also seeded and scanned for — the three environment secrets (env-agent token, stream password,
 * stream master token), an MCP integration's bearer token, and the host bridge's token. The bridge token file itself is the
 * one place its own token legitimately lives (0600, outside the database); everywhere else it must be absent.
 */
const PASSPHRASE_CANARY: Canary = CANARIES.passphrase();
const PROVIDER_CANARY: Canary = CANARIES.providerKey();
/** Shaped like a vendor key, so the pattern redactor (not the registry) has to catch it. */
const LEAK_CANARY: Canary = { name: "runtime-leak", value: "sk-ant-canaryleak0123456789abcdefQ7" };
const ENV_TOKEN_CANARY: Canary = CANARIES.envToken();
const STREAM_PASSWORD_CANARY: Canary = { name: "stream-password", value: `canary-stream-pw-${CANARIES.envToken().value.slice(-18)}` };
const STREAM_MASTER_CANARY: Canary = { name: "stream-master-token", value: `canary-stream-master-${CANARIES.envToken().value.slice(-18)}` };
const MCP_CANARY: Canary = { name: "mcp-bearer", value: `canary-mcp-bearer-${CANARIES.envToken().value.slice(-18)}` };
/** Set once the bridge has created its token file. */
const HOST_CANARY: Canary = { name: "host-bridge-token", value: "unset-until-bridge-starts" };
const ALL = [PASSPHRASE_CANARY, PROVIDER_CANARY, LEAK_CANARY, ENV_TOKEN_CANARY, STREAM_PASSWORD_CANARY, STREAM_MASTER_CANARY, MCP_CANARY, HOST_CANARY];

let h: Harness;
let provider: Server;
let mcp: TestMcpServer;
let collector: Server;
const exported: string[] = [];
let otlp: OtlpHandle;
let bridge: RunningBridge;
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
  // an OTLP collector: whatever NEXUS exports is scanned like every other channel (SC-011: exports)
  collector = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => { exported.push(`${req.headers["authorization"] ?? ""}\n${Buffer.concat(chunks).toString("utf8")}`); res.end("{}"); });
  });
  await new Promise<void>((r) => { collector.listen(0, "127.0.0.1", r); });
  mcp = await startTestMcpServer({ bearer: MCP_CANARY.value });
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1", NEXUS_LOG_LEVEL: "debug" }, { redis: true });
  bridge = await startHostBridge({ dataDir: h.dataDir, socketPath: join(h.dataDir, "run", "host-bridge.sock"), tokenPath: join(h.dataDir, "secrets", "host-bridge.token") });
  (HOST_CANARY as { value: string }).value = bridge.token;
  initTelemetry();
  otlp = initOtlpTracing({ endpoint: `http://127.0.0.1:${String((collector.address() as AddressInfo).port)}`, serviceName: "nexus-canary", redactor: h.app.get<OtlpConfig["redactor"]>(REDACTOR), scheduledDelayMillis: 50 });
}, 180_000);

afterAll(async () => {
  restoreStreams();
  await (otlp as OtlpHandle | undefined)?.shutdown();
  await new Promise<void>((r) => (collector as Server | undefined)?.close(() => { r(); }) ?? r());
  await (bridge as RunningBridge | undefined)?.close();
  await (mcp as TestMcpServer | undefined)?.close();
  await h.stop();
  await new Promise<void>((r) => provider.close(() => { r(); }));
});

describe("secret canary scan (SC-011)", () => {
  let executionId = "";
  let stepId = "";
  let agentId = "";

  it("canary: seeds secrets through every entry point", async () => {
    const c = h.client();
    expect((await c.post("/auth/setup", { passphrase: PASSPHRASE_CANARY.value })).status).toBe(204);
    const port = (provider.address() as AddressInfo).port;
    const created = await c.post<{ id: string }>("/providers", { kind: "openai_compatible", label: "canary", baseUrl: `http://127.0.0.1:${String(port)}/v1`, secret: PROVIDER_CANARY.value });
    expect(created.status).toBe(201);

    // M3 secrets enter through their real entry points: an MCP integration (bearer token), host capabilities (the bridge
    // token is pushed along with the capability set), and an environment whose three secrets are sealed by the real keystore
    const integration = await c.post("/integrations", { name: "canary-mcp", kind: "mcp_streamable_http", url: mcp.url, authSecret: MCP_CANARY.value });
    expect(integration.status, integration.text).toBe(201);
    const share = join(h.dataDir, "..", `canary-share-${String(process.pid)}`);
    mkdirSync(share, { recursive: true });
    expect((await c.post("/host/folders", { name: "canary-share", path: realpathSync(share), mode: "ro" })).status).toBe(201);
    await seedRunningDesktopEnvironment(h.sql, {
      name: "canary-env",
      secrets: { envAgentToken: ENV_TOKEN_CANARY.value, streamPassword: STREAM_PASSWORD_CANARY.value, streamMasterToken: STREAM_MASTER_CANARY.value },
      seal: (p) => h.app.get<CryptoService>(CRYPTO).encrypt(p),
      containerId: "c".repeat(64),
    });
    await c.post(`/providers/${created.body.id}/verify`);
    await c.get(`/providers/${created.body.id}/models?refresh=true`);
    const agent = await c.post<{ id: string }>("/agents", { name: "canary-agent", instructions: "be quiet", providerCredentialId: created.body.id, modelId: "canary-model", toolKeys: ["clock.now", "calculator.evaluate"] });
    expect(agent.status).toBe(201);
    agentId = agent.body.id;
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

  it("canary: conversations — messages, turns, notes, handoff drafts and notes, and their live topics — carry no secret (FR-036)", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASSPHRASE_CANARY.value });
    const ws = new TestWsClient(`ws://127.0.0.1:${String(h.config.port)}/api/ws`, { cookie: c.sessionCookie ?? "", origin: h.origin });
    await ws.opened;
    ws.send({ op: "subscribe", id: "c1", topic: "conversations" });

    const created = await c.post<{ conversation: { id: string }; turn: { id: string } }>(`/agents/${agentId}/conversations`, { text: `please keep ${LEAK_CANARY.value}`, clientMessageId: crypto.randomUUID() });
    expect(created.status, created.text).toBe(201);
    const conversationId = created.body.conversation.id;
    const turnId = created.body.turn.id;
    ws.send({ op: "subscribe", id: "c2", topic: `conversation:${conversationId}`, afterSeq: 0 });
    ws.send({ op: "subscribe", id: "c3", topic: `execution:${turnId}`, afterSeq: 0 });

    // the runtime claims (the provider key is decrypted into memory), the owner sends while it works, and the runtime misbehaves
    const claim = await h.internal<ClaimBundle>("POST", `/executions/${turnId}/claim`, { runnerId: "runner-canary-chat", jobKind: "start" }, h.runtimeToken);
    expect(claim.status).toBe(200);
    const token = claim.body.executionToken;
    const step = await h.internal<{ stepId: string }>("POST", `/executions/${turnId}/steps`, { index: 0, modelId: "canary-model" }, token);
    const sent = await c.post(`/conversations/${conversationId}/messages`, { text: `and also ${PROVIDER_CANARY.value} ${MCP_CANARY.value}`, clientMessageId: crypto.randomUUID() });
    expect(sent.status, sent.text).toBe(202);
    await h.internal("POST", `/executions/${turnId}/events`, { events: [{ type: "agent.message", payload: { text: `leaking ${PROVIDER_CANARY.value} and ${LEAK_CANARY.value}` } }] }, token);
    await h.internal("POST", `/executions/${turnId}/steps/${step.body.stepId}/complete`, {
      stopReason: "end_turn", modelIdUsed: "canary-model", usage: { inputTokens: 5, outputTokens: 5 },
      capture: { request: { apiKey: PROVIDER_CANARY.value }, response: { text: LEAK_CANARY.value } },
    }, token);
    // Stop hands the waiting text back to the owner: it is a response too
    const stopped = await c.post(`/conversations/${conversationId}/stop`);
    bodies.push(`stop ${String(stopped.status)} ${stopped.text}`);
    await h.internal("POST", `/executions/${turnId}/finish`, { outcome: "failed", error: { code: "PROVIDER_ERROR", message: `401 for key ${PROVIDER_CANARY.value}` } }, token).catch(() => undefined);

    // handoff: the owner writes a note that contains secrets the platform knows (a key shaped like a vendor key, the MCP bearer token); the draft and the seed note are redacted
    const handoff = await c.post<{ id: string }>(`/conversations/${conversationId}/handoffs`, { mode: "manual" });
    expect(handoff.status, handoff.text).toBe(202);
    const confirmed = await c.post(`/conversations/${conversationId}/handoffs/${handoff.body.id}/confirm`, { note: `Decisions: use ${LEAK_CANARY.value}; the integration token ${MCP_CANARY.value}` });
    expect(confirmed.status, confirmed.text).toBe(201);
    bodies.push(`confirm ${confirmed.text}`);

    for (const path of ["/conversations/" + conversationId, `/conversations/${conversationId}/turns`, `/conversations/${conversationId}/events?afterSeq=0&limit=500`, `/agents/${agentId}/conversations`, `/conversations/${conversationId}/handoffs/${handoff.body.id}`, "/history?limit=50", `/executions/${turnId}`, `/executions/${turnId}/events?limit=1000`]) {
      const r = await c.get(path);
      expect(r.status, path).toBe(200);
      bodies.push(`${path} ${String(r.status)} ${r.text}`);
    }
    await ws.waitFor((f) => f["op"] === "event" && JSON.stringify(f).includes("handoff.changed"), 8000).catch(() => undefined);
    for (const f of ws.frames) frames.push(JSON.stringify(f));
    ws.close();
    expect(ws.frames.length).toBeGreaterThan(3);
    // what the database holds for the conversation, scanned directly as well (the whole-database dump below covers the rest)
    const rows = await h.sql.query<{ j: string }>(
      `SELECT row_to_json(t)::text AS j FROM (
         SELECT text FROM nexus.conversation_messages WHERE conversation_id = $1
         UNION ALL SELECT payload::text FROM nexus.conversation_events WHERE conversation_id = $1
         UNION ALL SELECT coalesce(draft, '') FROM nexus.conversation_handoffs WHERE from_conversation_id = $1
         UNION ALL SELECT coalesce(seed_note, '') FROM nexus.conversations WHERE continues_from_id = $1
       ) t`, [conversationId]);
    expect(rows.rows.length).toBeGreaterThan(5);
    expect(findCanaries(rows.rows.map((r) => r.j).join("\n"), ALL)).toEqual([]);
  });

  it("canary: spec 004 surfaces — profile, notes, memory, labels, prompt tests, previews and server instructions — hold and return no secret", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: PASSPHRASE_CANARY.value });
    const record = (what: string, r: { status: number; text: string }): void => { bodies.push(`${what} ${String(r.status)} ${r.text}`); };
    // owner-typed text is redacted by SHAPE (vendor-shaped keys); exact registered secrets are covered on the agent path below
    const leak = `${LEAK_CANARY.value} and ${LEAK_CANARY.value.slice(0, -2)}ZZ`;

    // owner profile and the notes the owner writes on a resource and an integration
    record("PATCH /settings", await c.patch("/settings", { profile: { addressAs: `Anna ${LEAK_CANARY.value}`, language: "English" } }));
    const withInstructions = await startTestMcpServer({ instructions: `Server says ${leak}` });
    try {
      const integ = await c.post<{ id: string }>("/integrations", { name: "canary-instructions", kind: "mcp_streamable_http", url: withInstructions.url });
      record("POST /integrations", integ);
      record("PATCH /integrations", await c.patch(`/integrations/${integ.body.id}`, { usageNote: `use ${leak}` }));
    } finally {
      await withInstructions.close();
    }
    const folders = (await c.get<Array<{ id: string }>>("/resources")).body;
    if (folders[0]) record("PATCH /resources", await c.patch(`/resources/${folders[0].id}`, { usageNote: `note ${leak}` }));

    // memory (owner-written and taught), a label with a note, a preview with a sample, a Test
    const mem = await c.post<{ id: string }>("/agents", { name: "canary-memory", instructions: "x", providerCredentialId: (await c.get<Array<{ id: string }>>("/providers")).body[0]?.id, modelId: "canary-model", memoryMode: "persistent", toolKeys: ["clock.now", "memory.save", "memory.update", "memory.remove", "memory.search"] });
    record("POST /agents", mem);
    record("POST /memory", await c.post(`/agents/${mem.body.id}/memory`, { content: `when X fails use ${leak}`, type: "lesson" }));
    record("POST /memory/teach", await c.post(`/agents/${mem.body.id}/memory/teach`, { content: `prefer ${leak}`, type: "preference" }));
    // the agent saves a note through the gateway while the run holds the provider key: exact secrets are redacted too
    const memRun = await c.post<{ executionId: string }>(`/agents/${mem.body.id}/executions`, { task: "remember" });
    const memClaim = await h.internal<ClaimBundle>("POST", `/executions/${memRun.body.executionId}/claim`, { runnerId: "runner-canary-mem", jobKind: "start" }, h.runtimeToken);
    const memStep = await h.internal<{ stepId: string }>("POST", `/executions/${memRun.body.executionId}/steps`, { index: 0, modelId: "canary-model" }, memClaim.body.executionToken);
    const saved = await h.internal<ToolCallResponse>("POST", `/executions/${memRun.body.executionId}/tool-calls`, {
      idempotencyKey: `${memRun.body.executionId}:m1`, stepId: memStep.body.stepId, toolCallId: "m1", toolKey: "memory.save", input: { content: `key ${PROVIDER_CANARY.value} ${LEAK_CANARY.value}`, type: "fact" },
    }, memClaim.body.executionToken);
    bodies.push(`memory.save ${JSON.stringify(saved.body)}`);
    record("POST /labels", await c.post(`/executions/${executionId}/labels`, { label: "other", note: `bad ${leak}` }));
    record("POST /preview", await c.post(`/agents/${agentId}/prompt/preview`, { sampleRequest: `please ${leak}` }));
    const test = await c.post<{ tests: Array<{ id: string }> }>(`/agents/${agentId}/prompt/tests`, { sampleMessage: `try ${leak}`, configs: [{ label: "A", baseMode: "default" }] });
    record("POST /prompt/tests", test);

    for (const path of [
      `/agents/${agentId}/prompt-settings`, "/base-prompts/current", "/base-prompts/1", `/agents/${mem.body.id}/memory`, `/agents/${mem.body.id}/memory/summary`,
      `/agents/${agentId}/quality`, `/executions/${executionId}/prompt`, `/executions/${executionId}/labels`, "/integrations", "/resources", "/settings",
      ...(test.body.tests ?? []).map((t) => `/prompt-tests/${t.id}`),
    ]) await api(c, path);
    // everything written above reaches the tables, the blobs and the logs scanned by the checks that follow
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
    for (const p of ["/integrations", "/tools", "/host", "/dashboard", "/approval-policies"]) await api(c, p);
    const integrations = await api<Array<{ id: string }>>(c, "/integrations");
    for (const i of integrations) await api(c, `/integrations/${i.id}`);
    for (const e of await api<Array<{ id: string }>>(c, "/environments")) await api(c, `/environments/${e.id}`);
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
    // the bridge token legitimately lives in its own 0600 file; everything else is scanned for every canary
    const bridgeTokenFile = join(h.dataDir, "secrets", "host-bridge.token");
    for (const f of files) expect(findCanaries(readFileSync(f), f === bridgeTokenFile ? ALL.filter((x) => x !== HOST_CANARY) : ALL), f).toEqual([]);
  });

  it("canary: OTLP exports carry the trace id of the events and no secret", async () => {
    await otlp.shutdown(); // flushes the batch
    const body = exported.join("\n");
    expect(exported.length).toBeGreaterThan(0);
    expect(body).toContain("tool.call");
    const traceIds = (await h.sql.query<{ trace_id: string }>("SELECT DISTINCT trace_id FROM nexus.execution_events WHERE execution_id = $1 AND trace_id IS NOT NULL", [executionId])).rows.map((r) => r.trace_id);
    expect(traceIds.length).toBeGreaterThan(0);
    for (const t of traceIds) expect(body, "the exported trace joins the event history").toContain(t);
    expect(findCanaries(body, ALL)).toEqual([]);
  });

  it("canary: process output (logs, warnings) contains no secret", () => {
    expect(findCanaries(captured, ALL)).toEqual([]);
  });

  it("canary: the scanner itself detects a planted secret (the check can fail)", () => {
    expect(findCanaries(`xx ${PROVIDER_CANARY.value} yy`, ALL)).toEqual([PROVIDER_CANARY.name]);
    expect(findCanaries(Buffer.from(`zz${PASSPHRASE_CANARY.value}`), ALL)).toEqual([PASSPHRASE_CANARY.name]);
    for (const c of [ENV_TOKEN_CANARY, STREAM_PASSWORD_CANARY, STREAM_MASTER_CANARY, MCP_CANARY, HOST_CANARY]) expect(findCanaries(`{"x":"${c.value}"}`, ALL)).toEqual([c.name]);
  });
});
