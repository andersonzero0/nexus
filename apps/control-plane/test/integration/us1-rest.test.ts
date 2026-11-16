import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Agent, ExecutionDetail, ModelCatalogEntry, Page, ProviderCredential, ExecutionSummary, ToolSummary } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";
import type { TestApiClient } from "@nexus/testkit";

let h: Harness;
let c: TestApiClient;
let fake: Server;
let fakeUrl: string;
const SECRET = "sk-local-SECRET-1234567890";
let seenAuth: string | undefined;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  // a fake OpenAI-compatible endpoint (stands in for Ollama)
  fake = createServer((req, res) => {
    seenAuth = req.headers.authorization;
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json").end(JSON.stringify({ data: [{ id: "qwen2.5:3b" }, { id: "llama3.2:1b" }] }));
    } else res.writeHead(404).end();
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  fakeUrl = `http://127.0.0.1:${String((fake.address() as AddressInfo).port)}/v1`;
});
afterAll(async () => {
  (fake as Server | undefined)?.close();
  await (h as Harness | undefined)?.stop();
});

describe("providers (FR-007..FR-011)", () => {
  let provider: ProviderCredential;

  it("creates an OpenAI-compatible local endpoint, verifies it, never returns the secret, and masks it as a hint", async () => {
    const r = await c.post<ProviderCredential>("/providers", { kind: "openai_compatible", label: "ollama", baseUrl: fakeUrl, secret: SECRET });
    expect(r.status).toBe(201);
    provider = r.body;
    expect(provider).toMatchObject({ kind: "openai_compatible", status: "valid", secretHint: "7890", sendsDataExternally: false });
    expect(r.text).not.toContain(SECRET);
    expect(seenAuth).toBe(`Bearer ${SECRET}`);
    const list = await c.get<ProviderCredential[]>("/providers");
    expect(list.text).not.toContain(SECRET);
  });

  it("lists the discovered models and lets the user set pricing (price_source user)", async () => {
    const models = await c.get<ModelCatalogEntry[]>(`/providers/${provider.id}/models`);
    expect(models.body.map((m) => m.modelId).sort()).toEqual(["llama3.2:1b", "qwen2.5:3b"]);
    expect(models.body[0]).toMatchObject({ available: true, priceSource: "none" });
    const patched = await c.patch<ModelCatalogEntry>(`/providers/${provider.id}/models/${encodeURIComponent("qwen2.5:3b")}/pricing`, { inputPerMTok: 1, outputPerMTok: 2 });
    expect(patched.body).toMatchObject({ modelId: "qwen2.5:3b", priceInputPerMTok: 1, priceOutputPerMTok: 2, priceSource: "user" });
  });

  it("validates the shape: baseUrl required for openai_compatible; plain http only on loopback; unknown kind; duplicate label", async () => {
    expect((await c.post("/providers", { kind: "openai_compatible", label: "no-url" })).status).toBe(400);
    expect((await c.post("/providers", { kind: "openai_compatible", label: "remote-http", baseUrl: "http://example.com/v1" })).status).toBe(400);
    expect((await c.post("/providers", { kind: "nope", label: "x" })).status).toBe(400);
    expect((await c.post("/providers", { kind: "anthropic", label: "no-key" })).status).toBe(400);
    const dup = await c.post("/providers", { kind: "openai_compatible", label: "ollama", baseUrl: fakeUrl });
    expect(dup.status).toBe(409);
  });

  it("marks an unreachable endpoint invalid with a reason and flags non-loopback https as sending data externally", async () => {
    const r = await c.post<ProviderCredential>("/providers", { kind: "openai_compatible", label: "dead", baseUrl: "http://127.0.0.1:1/v1" });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe("invalid");
    expect(r.body.statusReason).toMatch(/unreachable/);
    const ext = await c.post<ProviderCredential>("/providers", { kind: "openai_compatible", label: "hosted", baseUrl: "https://llm.example.com/v1" });
    expect(ext.body.sendsDataExternally).toBe(true);
  });

  it("writes audit records for create/verify without secret material", async () => {
    const rows = await h.sql.query(`SELECT action, details::text AS d FROM nexus.audit_records WHERE target_kind = 'provider_credential'`);
    expect(rows.rows.map((x: { action: string }) => x.action)).toEqual(expect.arrayContaining(["credential.created", "credential.verified"]));
    expect(rows.rows.map((x: { d: string }) => x.d).join("\n")).not.toContain(SECRET);
  });

  it("deleting a credential lists affected agents and makes them misconfigured", async () => {
    const own = await c.post<ProviderCredential>("/providers", { kind: "openai_compatible", label: "to-delete", baseUrl: fakeUrl });
    const agent = await createAgent(c, own.body, { modelId: "qwen2.5:3b" });
    expect(agent.status).toBe("enabled");
    const del = await c.delete<{ affectedAgents: Array<{ id: string }> }>(`/providers/${own.body.id}`);
    expect(del.status).toBe(200);
    expect(del.body.affectedAgents.map((a) => a.id)).toEqual([agent.id]);
    const after = (await c.get<Agent>(`/agents/${agent.id}`)).body;
    expect(after).toMatchObject({ status: "misconfigured", providerCredentialId: null });
    expect(after.statusReasons).toContain("provider credential missing");
    const sub = await c.post<{ code: string }>(`/agents/${agent.id}/executions`, { task: "hi" });
    expect(sub.status).toBe(422);
    expect(sub.body.code).toBe("PROVIDER_CREDENTIAL_MISSING");
  });
});

describe("tools", () => {
  it("lists the catalog with kind, resource type and capability", async () => {
    const r = await c.get<ToolSummary[]>("/tools");
    expect(r.status).toBe(200);
    const nav = r.body.find((t) => t.key === "browser.navigate");
    expect(nav).toMatchObject({ kind: "resource", resourceType: "browser", capability: { key: "browser.navigate", access: "read", sensitivity: "low" } });
    expect(r.body.find((t) => t.key === "clock.now")).toMatchObject({ kind: "global", resourceType: null, capability: null });
  });
});

describe("agents (FR-001..FR-006)", () => {
  let provider: ProviderCredential;
  let agent: Agent;
  beforeAll(async () => {
    provider = await scriptedProvider(c, "scripted-agents");
    agent = await createAgent(c, provider, { name: "researcher", description: "d" });
  });

  it("creates with defaults and derives status enabled", () => {
    expect(agent).toMatchObject({ status: "enabled", enabled: true, memoryMode: "none", version: 1, limits: { maxSteps: 50, maxDurationS: 1800, maxSpendUsd: null } });
    expect(agent.toolKeys).toEqual(["calculator.evaluate", "clock.now"]);
  });

  it("enforces field bounds and unique names", async () => {
    expect((await c.post("/agents", { name: "x".repeat(81) })).status).toBe(400);
    expect((await c.post("/agents", { name: "ok", limits: { maxSteps: 501 } })).status).toBe(400);
    expect((await c.post("/agents", { name: "ok", limits: { maxDurationS: 9 } })).status).toBe(400);
    expect((await c.post("/agents", { name: "ok", toolKeys: ["nope.tool"] })).status).toBe(400);
    expect((await c.post("/agents", { name: "researcher" })).status).toBe(409);
  });

  it("a fresh agent without provider is misconfigured", async () => {
    const r = await c.post<Agent>("/agents", { name: "bare" });
    expect(r.body).toMatchObject({ status: "misconfigured", statusReasons: ["provider credential missing", "model not selected"] });
  });

  it("patches with optimistic concurrency (ifVersion → 409 VERSION_CONFLICT)", async () => {
    const ok = await c.patch<Agent>(`/agents/${agent.id}`, { description: "new", ifVersion: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ description: "new", version: 2 });
    const stale = await c.patch<{ code: string }>(`/agents/${agent.id}`, { description: "again", ifVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("VERSION_CONFLICT");
  });

  it("disable blocks submissions (AGENT_DISABLED) and enable restores them", async () => {
    const d = await c.post<Agent>(`/agents/${agent.id}/disable`, { runningExecutions: "let_finish" });
    expect(d.body).toMatchObject({ enabled: false, status: "disabled" });
    const sub = await c.post<{ code: string }>(`/agents/${agent.id}/executions`, { task: "x" });
    expect(sub.status).toBe(422);
    expect(sub.body.code).toBe("AGENT_DISABLED");
    expect((await c.post<Agent>(`/agents/${agent.id}/enable`)).body.status).toBe("enabled");
  });

  it("access lists tools with usability; resource tools without a grant are reported as not usable", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["clock.now", "browser.navigate"] });
    const r = await c.get<{ tools: Array<{ key: string; usable: boolean; reason: string | null }>; warnings: string[]; resources: unknown[] }>(`/agents/${a.id}/access`);
    expect(r.body.tools.find((t) => t.key === "clock.now")).toMatchObject({ usable: true });
    expect(r.body.tools.find((t) => t.key === "browser.navigate")).toMatchObject({ usable: false });
    expect(r.body.tools.find((t) => t.key === "browser.navigate")?.reason).toContain("no permission grant");
    expect(r.body.resources).toEqual([]);
  });

  it("submission is rejected with PERMISSION_MISSING when an assigned resource tool has no grant", async () => {
    const a = await createAgent(c, provider, { toolKeys: ["browser.navigate"] });
    const r = await c.post<{ code: string; context: { missing: Array<{ tool: string; capability: string }> } }>(`/agents/${a.id}/executions`, { task: "browse" });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe("PERMISSION_MISSING");
    expect(r.body.context.missing).toEqual([{ tool: "browser.navigate", capability: "browser.navigate" }]);
  });

  it("delete is rejected while executions are active, then soft-deletes keeping history", async () => {
    const a = await createAgent(c, provider);
    const execId = await submit(c, a.id);
    const blocked = await c.delete<{ code: string }>(`/agents/${a.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("AGENT_HAS_ACTIVE_EXECUTIONS");
    expect((await c.post(`/executions/${execId}/cancel`)).status).toBe(202);
    expect((await c.delete(`/agents/${a.id}`)).status).toBe(204);
    expect((await c.get(`/agents/${a.id}`)).status).toBe(404);
    const hist = await c.get<ExecutionDetail>(`/executions/${execId}`);
    expect(hist.body).toMatchObject({ state: "cancelled", agent: { id: a.id } });
  });
});

describe("executions (FR-012..FR-016)", () => {
  let agent: Agent;
  beforeAll(async () => {
    agent = await createAgent(c, await scriptedProvider(c, "scripted-exec"), { name: "exec-agent" });
  });

  it("submit returns 202 queued immediately with a state_changed event and the task as transcript", async () => {
    const id = await submit(c, agent.id, "Compute 17% of 2340");
    const d = await c.get<ExecutionDetail>(`/executions/${id}`);
    expect(d.body).toMatchObject({ state: "queued", activity: "idle", task: "Compute 17% of 2340", lastSeq: 1, agent: { id: agent.id, name: "exec-agent" } });
    const ev = await c.get<Array<{ type: string; seq: number; payload: Record<string, unknown> }>>(`/executions/${id}/events`);
    expect(ev.body).toHaveLength(1);
    expect(ev.body[0]).toMatchObject({ type: "execution.state_changed", seq: 1, payload: { from: null, to: "queued" } });
    const t = await h.sql.query(`SELECT version, role FROM nexus.transcript_entries WHERE execution_id = $1`, [id]);
    expect(t.rows).toEqual([{ version: 1, role: "user" }]);
  });

  it("enqueues a start job without secrets or task text", async () => {
    const { Queue } = await import("bullmq");
    const { Redis } = await import("ioredis");
    const id = await submit(c, agent.id, "SECRET-TASK-TEXT");
    const q = new Queue("executions", { connection: new Redis(h.redis?.url ?? "", { maxRetriesPerRequest: null }) });
    const job = (await q.getJobs(["waiting", "delayed", "active"])).find((j) => (j.data as { executionId: string }).executionId === id);
    expect(job?.data).toMatchObject({ kind: "start", executionId: id });
    expect(JSON.stringify(job?.data)).not.toContain("SECRET-TASK-TEXT");
    expect(job?.opts.attempts).toBe(1);
    await q.close();
  });

  it("validates the task (1–20,000 chars) and the resource scope", async () => {
    expect((await c.post(`/agents/${agent.id}/executions`, { task: "" })).status).toBe(400);
    expect((await c.post(`/agents/${agent.id}/executions`, { task: "x".repeat(20_001) })).status).toBe(400);
    expect((await c.post(`/agents/${agent.id}/executions`, { task: "ok", resourceScope: ["not-a-uuid"] })).status).toBe(400);
  });

  it("lists with filters and cursor pagination; unknown ids are 404", async () => {
    for (let i = 0; i < 3; i++) await submit(c, agent.id, `task ${String(i)}`);
    const p1 = await c.get<Page<ExecutionSummary>>(`/executions?agentId=${agent.id}&limit=2`);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.nextCursor).not.toBeNull();
    const p2 = await c.get<Page<ExecutionSummary>>(`/executions?agentId=${agent.id}&limit=50&cursor=${String(p1.body.nextCursor)}`);
    const ids = new Set([...p1.body.items, ...p2.body.items].map((e) => e.id));
    expect(ids.size).toBe(p1.body.items.length + p2.body.items.length);
    expect((await c.get<Page<ExecutionSummary>>(`/executions?state=completed`)).body.items).toEqual([]);
    expect((await c.get("/executions/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await c.get("/executions/not-a-uuid")).status).toBe(400);
  });

  it("cancelling a queued execution is immediate and idempotent for terminal states", async () => {
    const id = await submit(c, agent.id);
    const r1 = await c.post<{ state: string }>(`/executions/${id}/cancel`);
    expect(r1).toMatchObject({ status: 202, body: { state: "cancelled" } });
    const r2 = await c.post<{ state: string }>(`/executions/${id}/cancel`);
    expect(r2).toMatchObject({ status: 202, body: { state: "cancelled" } });
    const d = (await c.get<ExecutionDetail>(`/executions/${id}`)).body;
    expect(d.endedAt).not.toBeNull();
  });

  it("requires a session for every route", async () => {
    const anon = h.client();
    expect((await anon.get("/executions")).status).toBe(401);
    expect((await anon.get("/providers")).status).toBe(401);
    expect((await anon.get("/agents")).status).toBe(401);
    expect((await anon.get("/tools")).status).toBe(401);
  });
});
