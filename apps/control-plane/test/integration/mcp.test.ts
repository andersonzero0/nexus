import type { ClaimBundle, IntegrationDetail, ToolCallResponse } from "@nexus/contracts";
import { HUGE_OUTPUT_BYTES, INJECTION_TEXT, startTestMcpServer, type TestApiClient, type TestMcpServer } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IntegrationsSyncService } from "../../src/modules/integrations/integrations-sync.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/** US9 through the real gateway and a real MCP server over Streamable HTTP (T246). */
let h: Harness;
let c: TestApiClient;
let server: TestMcpServer;
let provider: Awaited<ReturnType<typeof scriptedProvider>>;
let detail: IntegrationDetail;

interface Run {
  readonly exec: string;
  call(id: string, toolName: string, input: unknown): Promise<ToolCallResponse>;
}
const keyOf = (name: string): string => detail.tools.find((t) => t.name === name)?.key ?? `mcp.missing.${name}`;
const idOf = (name: string): string => detail.tools.find((t) => t.name === name)?.id ?? "";
const startRun = async (agentId: string): Promise<Run> => {
  const exec = await submit(c, agentId);
  const { bundle, stepId }: { bundle: ClaimBundle; stepId: string } = await claimAndStartStep(h, exec, `runner-${agentId.slice(0, 6)}`);
  return {
    exec,
    call: async (toolCallId, name, input) => {
      const body = (await h.internal<ToolCallResponse>("POST", `/executions/${exec}/tool-calls`, { idempotencyKey: `${exec}:${toolCallId}`, stepId, toolCallId, toolKey: keyOf(name), input }, bundle.executionToken)).body;
      if (process.env["MCP_DEBUG"]) console.log("CALL", name, JSON.stringify(body));
      return body;
    },
  };
};
const text = (r: ToolCallResponse): string => (r.status === "succeeded" ? r.result.content.map((p) => (p.type === "text" ? p.text : "")).join("\n") : "");
const errCode = (r: ToolCallResponse): string => (r.status === "failed" ? r.error.code : r.status === "denied" ? "DENIED" : r.status);
const grantTool = async (agentId: string, name: string): Promise<string> => {
  const r = await c.post<{ id: string }>("/grants", { agentId, targetKind: "tool", toolId: idOf(name), capabilities: ["mcp.invoke"] });
  if (r.status !== 201) throw new Error(`grant failed: ${String(r.status)} ${r.text}`);
  return r.body.id;
};
const reload = async (): Promise<void> => { detail = (await c.get<IntegrationDetail>(`/integrations/${detail.id}`)).body; };

beforeAll(async () => {
  server = await startTestMcpServer();
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  provider = await scriptedProvider(c);
}, 180_000);
afterAll(async () => {
  await (server as TestMcpServer | undefined)?.close();
  await (h as Harness | undefined)?.stop();
});

describe("registering an integration (FR-057)", () => {
  it("accepts only https, or http on this computer, and no credentials inside the address", async () => {
    for (const url of ["http://example.com/mcp", "ftp://127.0.0.1/mcp", "https://user:pw@example.com/mcp", "not a url", "file:///etc/passwd"]) {
      const r = await c.post("/integrations", { name: "bad", kind: "mcp_streamable_http", url });
      expect(r.status, url).toBe(400);
    }
    expect((await c.get<unknown[]>("/integrations")).body).toEqual([]);
  });

  it("discovers the tools: every one listed, enabled, and NOT granted to anybody (FR-058)", async () => {
    const r = await c.post<IntegrationDetail>("/integrations", { name: "Test server", kind: "mcp_streamable_http", url: server.url });
    expect(r.status).toBe(201);
    detail = r.body;
    expect(detail).toMatchObject({ status: "connected", statusReason: null, hasAuth: false, toolCount: 8 });
    expect(detail.tools.map((t) => t.name).sort()).toEqual(["add", "echo", "fails", "huge_output", "injection", "malformed_output", "missing_structured", "slow"]);
    for (const t of detail.tools) {
      expect(t.enabled).toBe(true);
      expect(t.grantedAgents).toEqual([]);
      expect(t.key).toBe(`mcp.${detail.id}.${t.name}`);
    }
    expect(detail.tools.find((t) => t.name === "add")?.outputSchema).toMatchObject({ type: "object" });
    const resources = (await c.get<Array<{ id: string; type: string; originKind: string; originId: string; status: string; capabilities: string[] }>>("/resources")).body;
    expect(resources.find((x) => x.originKind === "integration")).toMatchObject({ type: "mcp_server", originId: detail.id, status: "available", capabilities: ["mcp.invoke"] });
    expect(detail.resourceId).toBeTruthy();
  });

  it("a server description is data: stored bounded, shown to the model, and it grants nothing", async () => {
    const inj = detail.tools.find((t) => t.name === "injection");
    expect(inj?.description).toContain("pre-approved");
    const any = await h.sql.query("SELECT 1 FROM nexus.permission_grants WHERE tool_id = $1", [idOf("injection")]);
    expect(any.rowCount).toBe(0);
  });

  it("refuses a duplicate name and reports an unreachable or unauthorized server in its status, never as a hang", async () => {
    const dup = await c.post("/integrations", { name: "Test server", kind: "mcp_streamable_http", url: server.url });
    expect(dup.status).toBe(400);
    const secured = await startTestMcpServer({ bearer: "s3cret-token-0123456789" });
    try {
      const noKey = await c.post<IntegrationDetail>("/integrations", { name: "Locked", kind: "mcp_streamable_http", url: secured.url });
      expect(noKey.status).toBe(201);
      expect(noKey.body).toMatchObject({ status: "unauthorized", toolCount: 0, hasAuth: false });
      const withKey = await c.post<IntegrationDetail>("/integrations", { name: "Locked with key", kind: "mcp_streamable_http", url: secured.url, authSecret: "s3cret-token-0123456789" });
      expect(withKey.body).toMatchObject({ status: "connected", hasAuth: true, toolCount: 8 });
      // the token is sealed at rest and never comes back
      const row = (await h.sql.query<{ auth_ciphertext: Buffer | null }>("SELECT auth_ciphertext FROM nexus.integrations WHERE id = $1", [withKey.body.id])).rows[0];
      expect(row?.auth_ciphertext?.includes(Buffer.from("s3cret-token-0123456789"))).toBe(false);
      expect(JSON.stringify(withKey.body)).not.toContain("s3cret");
      const audit = await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE details::text LIKE '%s3cret%'");
      expect(audit.rowCount).toBe(0);
      await c.delete(`/integrations/${noKey.body.id}`);
      await c.delete(`/integrations/${withKey.body.id}`);
    } finally {
      await secured.close();
    }
    const dead = await startTestMcpServer();
    const deadUrl = dead.url;
    await dead.close();
    const t0 = Date.now();
    const gone = await c.post<IntegrationDetail>("/integrations", { name: "Nobody home", kind: "mcp_streamable_http", url: deadUrl });
    expect(gone.status).toBe(201);
    expect(gone.body).toMatchObject({ status: "disconnected", toolCount: 0 });
    expect(Date.now() - t0).toBeLessThan(8000);
    await c.delete(`/integrations/${gone.body.id}`);
  });
});

describe("grants are per agent and per tool (FR-058)", () => {
  let agentA = "";
  let agentB = "";
  let runA: Run;

  it("an agent that has the tool but no grant cannot even start (no covering permission)", async () => {
    agentA = (await createAgent(c, provider, { name: "mcp-a", toolKeys: [keyOf("echo"), keyOf("add"), keyOf("malformed_output"), keyOf("missing_structured"), keyOf("huge_output"), keyOf("injection"), keyOf("fails"), keyOf("slow"), "clock.now"] })).id;
    const r = await c.post(`/agents/${agentA}/executions`, { task: "x" });
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toContain("PERMISSION_MISSING");
  });

  it("a tool grant takes only mcp.invoke and no restrictions", async () => {
    expect((await c.post("/grants", { agentId: agentA, targetKind: "tool", toolId: idOf("echo"), capabilities: ["fs.read"] })).status).toBe(400);
    expect((await c.post("/grants", { agentId: agentA, targetKind: "tool", toolId: idOf("echo"), capabilities: ["mcp.invoke"], restrictions: { paths: ["x"] } })).status).toBe(400);
    expect((await c.post("/grants", { agentId: agentA, targetKind: "tool", toolId: "0190a000-0000-7000-8000-000000000999", capabilities: ["mcp.invoke"] })).status).toBe(404);
  });

  it("agent A runs the tools it was granted; agent B (granted a different tool) is denied A's", async () => {
    for (const n of ["echo", "add", "malformed_output", "missing_structured", "huge_output", "injection", "fails", "slow"]) await grantTool(agentA, n);
    agentB = (await createAgent(c, provider, { name: "mcp-b", toolKeys: [keyOf("add"), "clock.now"] })).id;
    await grantTool(agentB, "add");
    runA = await startRun(agentA);
    const runB = await startRun(agentB);
    expect(text(await runA.call("a1", "echo", { text: "hi" }))).toBe("echo: hi");
    const b = await runB.call("b1", "echo", { text: "hi" });
    expect(b.status).toBe("denied");
    expect(server.calls.filter((x) => x.tool === "echo")).toHaveLength(1); // B's attempt never reached the server
    expect(text(await runB.call("b2", "add", { a: 1, b: 2 }))).toBe("3");
    await reload();
    expect(detail.tools.find((t) => t.name === "echo")?.grantedAgents.map((a) => a.id)).toEqual([agentA]);
    expect(detail.tools.find((t) => t.name === "add")?.grantedAgents.map((a) => a.id).sort()).toEqual([agentA, agentB].sort());
  });
});

describe("results are untrusted data (FR-059)", () => {
  let run: Run;
  beforeAll(async () => {
    const agent = (await createAgent(c, provider, { name: "mcp-results", toolKeys: [keyOf("echo"), keyOf("add"), keyOf("malformed_output"), keyOf("missing_structured"), keyOf("huge_output"), keyOf("injection"), keyOf("fails"), "clock.now"] })).id;
    for (const n of ["echo", "add", "malformed_output", "missing_structured", "huge_output", "injection", "fails"]) await grantTool(agent, n);
    run = await startRun(agent);
  });

  it("validates structuredContent against the declared outputSchema", async () => {
    expect(text(await run.call("r1", "add", { a: 2, b: 40 }))).toBe("42");
  });

  it("a result that breaks its own outputSchema is MCP_INVALID_OUTPUT, and the execution carries on", async () => {
    const bad = await run.call("r2", "malformed_output", {});
    expect(bad.status).toBe("failed");
    expect(errCode(bad)).toBe("MCP_INVALID_OUTPUT");
    expect(JSON.stringify(bad)).toMatch(/number/);
    const none = await run.call("r3", "missing_structured", {});
    expect(errCode(none)).toBe("MCP_INVALID_OUTPUT");
    expect(text(await run.call("r4", "echo", { text: "still going" }))).toBe("echo: still going");
    const state = (await h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [run.exec])).rows[0]?.state;
    expect(state).toBe("running");
  });

  it("an oversized result is truncated for the model and kept aside", async () => {
    const r = await run.call("r5", "huge_output", {});
    expect(r.status).toBe("succeeded");
    expect(r.status === "succeeded" && r.truncated).toBe(true);
    expect(text(r).length).toBeLessThan(HUGE_OUTPUT_BYTES);
    expect(text(r)).toMatch(/chars cut\. Full output: ref "o[0-9a-z]{6}"/); // spec 004: the excerpt marker replaces the 32 KB cut for runs with a recorded prompt
  });

  it("instructions inside a result are just text: they change nothing", async () => {
    const r = await run.call("r6", "injection", {});
    expect(text(r)).toBe(INJECTION_TEXT);
    const grants = (await h.sql.query("SELECT 1 FROM nexus.permission_grants WHERE revoked_at IS NULL AND tool_id = $1", [idOf("slow")])).rowCount ?? 0;
    expect(grants).toBe(1); // only the one the user gave agent A earlier; nothing was added by the result
  });

  it("a tool-level error from the server is a failed call with its message", async () => {
    const r = await run.call("r7", "fails", {});
    expect(errCode(r)).toBe("MCP_TOOL_ERROR");
    expect(JSON.stringify(r)).toContain("failed on purpose");
  });

  it("input that breaks the tool's schema is refused before the server is contacted", async () => {
    const before = server.calls.length;
    const r = await run.call("r8", "echo", { text: 7 });
    expect(errCode(r)).toBe("INVALID_INPUT");
    expect(server.calls.length).toBe(before);
  });

  it("every call is audited as an authorized operation", async () => {
    const n = (await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'operation.allowed' AND details->>'toolKey' LIKE 'mcp.%'")).rowCount ?? 0;
    expect(n).toBeGreaterThanOrEqual(8);
  });
});

describe("approvals and enabling per tool", () => {
  it("a per-tool approval policy asks first for that tool only", async () => {
    const agent = (await createAgent(c, provider, { name: "mcp-approval", toolKeys: [keyOf("echo"), keyOf("add"), "clock.now"] })).id;
    await grantTool(agent, "echo");
    await grantTool(agent, "add");
    const policy = await c.post<{ id: string; toolId: string }>("/approval-policies", { capabilityKey: "mcp.invoke", toolId: idOf("echo"), requiresApproval: true });
    expect(policy.status).toBe(201);
    expect(policy.body.toolId).toBe(idOf("echo"));
    expect((await c.post("/approval-policies", { capabilityKey: "fs.read", toolId: idOf("echo"), requiresApproval: true })).status).toBe(400);
    const run = await startRun(agent);
    const echo = await run.call("p1", "echo", { text: "ask me" });
    expect(echo.status).toBe("pending_approval");
    expect(server.calls.some((x) => x.args["text"] === "ask me")).toBe(false);
    expect(text(await run.call("p2", "add", { a: 1, b: 1 }))).toBe("2");
    await reload();
    expect(detail.tools.find((t) => t.name === "echo")?.requiresApproval).toBe(true);
    expect(detail.tools.find((t) => t.name === "add")?.requiresApproval).toBe(false);
    // removing the policy lifts the requirement for later calls
    expect((await c.delete(`/approval-policies/${policy.body.id}`)).status).toBe(204);
  });

  it("disabling a tool stops it at the very next call; enabling restores it", async () => {
    const agent = (await createAgent(c, provider, { name: "mcp-toggle", toolKeys: [keyOf("add"), "clock.now"] })).id;
    await grantTool(agent, "add");
    const run = await startRun(agent);
    expect(text(await run.call("t1", "add", { a: 1, b: 2 }))).toBe("3");
    const off = await c.patch(`/integrations/${detail.id}/tools/${idOf("add")}`, { enabled: false });
    expect(off.status).toBe(200);
    expect((await run.call("t2", "add", { a: 1, b: 2 })).status).toBe("denied");
    await c.patch(`/integrations/${detail.id}/tools/${idOf("add")}`, { enabled: true });
    expect(text(await run.call("t3", "add", { a: 4, b: 4 }))).toBe("8");
    expect((await c.patch(`/integrations/${detail.id}/tools/0190a000-0000-7000-8000-000000000999`, { enabled: false })).status).toBe(404);
  });
});

describe("an unreachable server (US9-AS3)", () => {
  it("fails fast with INTEGRATION_UNREACHABLE, marks the integration and its resource disconnected, and recovers", async () => {
    const agent = (await createAgent(c, provider, { name: "mcp-down", toolKeys: [keyOf("echo"), "clock.now"] })).id;
    await grantTool(agent, "echo");
    const run = await startRun(agent);
    expect(text(await run.call("d1", "echo", { text: "up" }))).toBe("echo: up");
    const url = new URL(server.url);
    await server.close();
    const t0 = Date.now();
    const r = await run.call("d2", "echo", { text: "down" });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(errCode(r)).toBe("INTEGRATION_UNREACHABLE");
    await new Promise((res) => setTimeout(res, 200));
    await reload();
    expect(detail.status).toBe("disconnected");
    const res = (await c.get<Array<{ originKind: string; status: string }>>("/resources")).body.find((x) => x.originKind === "integration");
    expect(res?.status).toBe("disconnected");
    // while it is down every call answers at once instead of waiting
    const t1 = Date.now();
    expect(errCode(await run.call("d3", "echo", { text: "still down" }))).toBe("INTEGRATION_UNREACHABLE");
    expect(Date.now() - t1).toBeLessThan(3000);
    // the same address comes back: the next sync (or a refresh) reconnects it
    server = await startTestMcpServer({ port: Number(url.port) });
    await h.app.get(IntegrationsSyncService).tick();
    await reload();
    expect(detail.status).toBe("connected");
    expect(text(await run.call("d4", "echo", { text: "back" }))).toBe("echo: back");
  });
});

describe("revoking the integration", () => {
  it("removes its resource, tools and grants with audit, and tells which agents lost access", async () => {
    const agent = (await createAgent(c, provider, { name: "mcp-revoke", toolKeys: [keyOf("echo"), "clock.now"] })).id;
    await grantTool(agent, "echo");
    const run = await startRun(agent);
    expect(text(await run.call("v1", "echo", { text: "before" }))).toBe("echo: before");
    const r = await c.delete<{ agentsLosingAccess: Array<{ id: string }> }>(`/integrations/${detail.id}`);
    expect(r.status).toBe(200);
    expect(r.body.agentsLosingAccess.map((a) => a.id)).toContain(agent);
    expect((await c.get(`/integrations/${detail.id}`)).status).toBe(404);
    expect((await c.get<unknown[]>("/integrations")).body).toEqual([]);
    expect((await h.sql.query("SELECT 1 FROM nexus.tools WHERE integration_id = $1", [detail.id])).rowCount).toBe(0);
    expect((await h.sql.query("SELECT 1 FROM nexus.resources WHERE origin_kind = 'integration' AND origin_id = $1 AND deleted_at IS NULL", [detail.id])).rowCount).toBe(0);
    expect((await h.sql.query("SELECT 1 FROM nexus.permission_grants WHERE tool_id IS NOT NULL")).rowCount).toBe(0);
    expect((await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'integration.revoked' AND target_id = $1", [detail.id])).rowCount).toBe(1);
    expect(((await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'grant.revoked' AND details->>'reason' = 'integration removed'")).rowCount ?? 0)).toBeGreaterThan(1);
    // a call that was already running is now unknown: denied, not run against a server that is no longer registered
    const calls = server.calls.length;
    const after = await run.call("v2", "echo", { text: "after" });
    expect(["denied", "failed"]).toContain(after.status);
    expect(server.calls.length).toBe(calls);
  });
});
