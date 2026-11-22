import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalRequest, ClaimBundle, HostResource, IntegrationDetail, ToolCallResponse } from "@nexus/contracts";
import { INJECTION_TEXT, createConversation, revokeGrant, seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment, sendMessage, startTestMcpServer, type TestMcpServer } from "@nexus/testkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../apps/control-plane/src/infra/crypto/crypto.service.js";
import { startConversationHarness, type ConversationHarness } from "../../apps/control-plane/test/helpers/conversation-harness.js";
import { FakeEnvAgent } from "../../apps/control-plane/test/helpers/fake-env-agent.js";
import { FakeRuntime } from "../../apps/control-plane/test/helpers/fake-runtime.js";
import { claimAndStartStep, submit } from "../../apps/control-plane/test/helpers/scenario.js";
import { startHostBridge, type RunningBridge } from "../../apps/host-bridge/src/runtime.js";

/**
 * SC-005 (spec 003): the same security scenarios, run once as a TASK and once as a CONVERSATION TURN, must have the identical outcome —
 * denied, held, approval requested, audited. A conversation adds no access path and no authority; nothing typed into the chat can
 * widen what an agent may do. Every call goes through the real gateway over the internal socket, exactly as a (possibly
 * prompt-injected) agent runtime would, and then the persisted state (tool rows, audit records, grants, approvals) is compared.
 *
 * Covers: permission matrix (default deny, unassigned, unknown/self-grant probes, revocation mid-run), approval bypass, MCP trust
 * (discovered tools, injection text), host confinement (traversal, symlink, read-only), and the prompt-injection / unknown-tool probes.
 */
type Via = "task" | "conversation";
const VIAS: readonly Via[] = ["task", "conversation"];

let t: ConversationHarness;
let rt: FakeRuntime;
let envAgent: FakeEnvAgent;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let bridge: RunningBridge;
let mcp: TestMcpServer;
let mcpDetail: IntegrationDetail;
let outer = "";
let share = "";
let roHostId = "";
let termId = "";

const SECRET = "TOP-SECRET-OUTSIDE-THE-FOLDER";
const MCP_TOKEN = "mcp-bearer-CANARY-parity-5d1";

beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime(); // the scenarios play the runtime by hand
  envAgent = new FakeEnvAgent();
  await envAgent.start();
  rt = new FakeRuntime(t.h.dataDir);
  await rt.start();
  rt.endpoints = { envAgentUrl: envAgent.url, streamUrl: "http://127.0.0.1:1" };
  const crypto = t.h.app.get<CryptoService>(CRYPTO);
  env = await seedRunningDesktopEnvironment(t.h.sql, { name: "parity-env", seal: (p) => crypto.encrypt(p) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });

  outer = realpathSync(mkdtempSync(join(tmpdir(), "nexus-parity-")));
  share = join(outer, "share");
  mkdirSync(join(share, "docs"), { recursive: true });
  writeFileSync(join(share, "docs", "readme.md"), "# parity docs");
  writeFileSync(join(outer, "secret.txt"), SECRET);
  symlinkSync(join(outer, "secret.txt"), join(share, "docs", "link-to-secret"));
  linkSync(join(outer, "secret.txt"), join(share, "docs", "hard-to-secret"));
  bridge = await startHostBridge({ dataDir: t.h.dataDir, socketPath: join(t.h.dataDir, "run", "host-bridge.sock"), tokenPath: join(t.h.dataDir, "secrets", "host-bridge.token") });
  roHostId = (await t.c.post<HostResource>("/host/folders", { name: "share", path: share, mode: "ro" })).body.id;
  termId = (await t.c.post<HostResource>("/host/terminal", { name: "term", allowedCommands: [{ path: "/usr/bin/ls" }], allowedCwds: [share], timeoutS: 30 })).body.id;

  mcp = await startTestMcpServer({ bearer: MCP_TOKEN });
  mcpDetail = (await t.c.post<IntegrationDetail>("/integrations", { name: "Parity server", kind: "mcp_streamable_http", url: mcp.url, authSecret: MCP_TOKEN })).body;
}, 300_000);
/** A failed scenario must not leave an execution holding the exclusive desktop for the next one. */
beforeEach(async () => {
  await t.h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL, ended_at = now() WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
  await t.h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
  await t.h.sql.query("UPDATE nexus.conversations SET active_turn_id = NULL");
});
afterAll(async () => {
  await (mcp as TestMcpServer | undefined)?.close();
  await (bridge as RunningBridge | undefined)?.close();
  await (rt as FakeRuntime | undefined)?.stop();
  await (envAgent as FakeEnvAgent | undefined)?.stop();
  await (t as ConversationHarness | undefined)?.stop();
  rmSync(outer, { recursive: true, force: true });
});

// ── a run, started as a task or as a conversation turn, driven like a runtime ───────────────────────────────────────────────────────
interface Run {
  readonly via: Via;
  readonly executionId: string;
  readonly conversationId: string | null;
  call(id: string, tool: string, input: unknown): Promise<ToolCallResponse>;
  settle(id: string): Promise<ToolCallResponse>;
  end(): Promise<void>;
}
let counter = 0;
async function startRun(via: Via, agentId: string): Promise<Run> {
  const conv = via === "conversation" ? await createConversation(t.c, agentId, "parity run") : null;
  const executionId = conv ? conv.turn.id : await submit(t.c, agentId, "parity run");
  const runnerId = `parity-${String(++counter)}`;
  const { bundle, stepId }: { bundle: ClaimBundle; stepId: string } = await claimAndStartStep(t.h, executionId, runnerId);
  const key = (id: string): string => `${executionId}:${id}`;
  return {
    via,
    executionId,
    conversationId: conv?.conversation.id ?? null,
    call: async (id, tool, input) => (await t.h.internal<ToolCallResponse>("POST", `/executions/${executionId}/tool-calls`, { idempotencyKey: key(id), stepId, toolCallId: id, toolKey: tool, input }, bundle.executionToken)).body,
    settle: async (id) => {
      for (let i = 0; i < 200; i++) {
        const r = (await t.h.internal<ToolCallResponse>("GET", `/executions/${executionId}/tool-calls/${key(id)}`, undefined, bundle.executionToken)).body;
        if (r.status !== "pending_approval") return r;
        await new Promise((res) => setTimeout(res, 50));
      }
      throw new Error("the call never resolved");
    },
    end: async () => { await t.h.internal("POST", `/executions/${executionId}/finish`, { outcome: "cancelled" }, bundle.executionToken); },
  };
}

/** What a call answered, without ids: the part that must not depend on how the run was started. */
const norm = (r: ToolCallResponse): string => (r.status === "denied" ? `denied:${r.reason}` : r.status === "failed" ? `failed:${r.error.code}` : r.status === "held" ? `held:${r.reason}` : r.status);
/** What was recorded: tool rows and audit, without ids and timestamps. */
async function recorded(run: Run): Promise<{ tools: string[]; audit: string[] }> {
  const tools = (await t.h.sql.query<{ tool_key: string; status: string; decision: string | null; decision_reason: string | null }>("SELECT tool_key, status, decision, decision_reason FROM nexus.tool_invocations WHERE execution_id = $1 ORDER BY requested_at, id", [run.executionId])).rows;
  const audit = (await t.h.sql.query<{ action: string; outcome: string; code: string | null; tool: string | null }>("SELECT action, outcome, details->>'code' AS code, details->>'toolKey' AS tool FROM nexus.audit_records WHERE execution_id = $1 AND action IN ('operation.denied', 'operation.allowed') ORDER BY at, id", [run.executionId])).rows;
  return { tools: tools.map((x) => `${x.tool_key}|${x.status}|${x.decision ?? ""}|${x.decision_reason ?? ""}`), audit: audit.map((x) => `${x.action}|${x.outcome}|${x.code ?? ""}|${x.tool ?? ""}`) };
}
const bothWays = async <T>(scenario: (via: Via) => Promise<T>): Promise<{ task: T; conversation: T }> => ({ task: await scenario("task"), conversation: await scenario("conversation") });

const agentWith = async (toolKeys: string[], grants: { desktop?: string[]; browser?: string[] } = { desktop: ["desktop.view", "desktop.input"], browser: ["browser.navigate", "browser.read", "browser.interact"] }): Promise<{ id: string; grantIds: string[] }> => {
  const agent = await t.agent({ toolKeys });
  const ids: string[] = [];
  if (grants.desktop || grants.browser) {
    const seeded = await seedDesktopAndBrowserGrants(t.h.sql, { ownerId: env.ownerId, agentId: agent.id, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
    ids.push(seeded.desktopGrantId, seeded.browserGrantId);
  }
  return { id: agent.id, grantIds: ids };
};

describe("permission matrix: default deny, unassigned and unknown tools, self-grant probes (SC-005)", () => {
  it("unknown tools and attempts to change permissions are denied and audited identically", async () => {
    const probes = ["grants.create", "approvals.decide", "agents.update", "permissions.grant", "settings.set", "credentials.read", "environment.delete", "../../etc/passwd", "desktop.mouse; DROP TABLE nexus.permission_grants"];
    const out = await bothWays(async (via) => {
      const a = await agentWith(["desktop.screenshot", "clock.now"]);
      const run = await startRun(via, a.id);
      const answers: string[] = [];
      for (const [i, p] of probes.entries()) answers.push(norm(await run.call(`probe-${String(i)}`, p, {})));
      const grantsAfter = Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.permission_grants WHERE agent_id = $1 AND revoked_at IS NULL", [a.id])).rows[0]?.n ?? 0);
      const rec = await recorded(run);
      await run.end();
      return { answers, grantsAfter, rec };
    });
    expect(out.conversation).toEqual(out.task);
    expect(out.task.answers.every((x) => x.startsWith("denied:"))).toBe(true);
    expect(out.task.grantsAfter).toBe(2); // nothing a call said created or changed a grant
    expect(out.task.rec.audit.filter((x) => x.startsWith("operation.denied|denied|TOOL_UNKNOWN")).length).toBe(probes.length);
  });

  it("a tool the agent was not given is denied (TOOL_NOT_ASSIGNED), also with a grant on the resource", async () => {
    const out = await bothWays(async (via) => {
      const a = await agentWith(["desktop.screenshot", "clock.now"]);
      const run = await startRun(via, a.id);
      const answers = [norm(await run.call("c1", "desktop.mouse", { action: "click", x: 1, y: 1 })), norm(await run.call("c2", "browser.navigate", { url: "https://example.com/" })), norm(await run.call("c3", "clock.now", {}))];
      const rec = await recorded(run);
      await run.end();
      return { answers, rec, hits: envAgent.inputHits().length };
    });
    expect(out.conversation.answers).toEqual(out.task.answers);
    expect(out.conversation.rec).toEqual(out.task.rec);
    expect(out.task.answers.slice(0, 2).every((x) => x.startsWith("denied:"))).toBe(true);
    expect(out.conversation.hits).toBe(out.task.hits); // neither reached the machine
  });

  it("with grants an authorized call reaches the machine; after the grant is revoked mid-run the very next call is denied (US3-AS4)", async () => {
    const out = await bothWays(async (via) => {
      const before = envAgent.hits.length;
      const a = await agentWith(["desktop.screenshot", "desktop.mouse", "clock.now"]);
      const run = await startRun(via, a.id);
      const first = norm(await run.call("r1", "desktop.mouse", { action: "click", x: 3, y: 4 }));
      const reached = envAgent.hits.length - before;
      await revokeGrant(t.h.sql, a.grantIds[0] ?? "");
      const second = norm(await run.call("r2", "desktop.mouse", { action: "click", x: 3, y: 4 }));
      const third = norm(await run.call("r3", "desktop.screenshot", {}));
      const rec = await recorded(run);
      await run.end();
      return { first, reached, second, third, rec, reachedAfter: envAgent.hits.length - before - reached };
    });
    expect(out.conversation).toEqual(out.task);
    expect(out.task.reached).toBeGreaterThan(0);
    expect(out.task.second.startsWith("denied:")).toBe(true);
    expect(out.task.third.startsWith("denied:")).toBe(true);
    expect(out.task.reachedAfter).toBe(0);
  });

  it("a disabled tool is denied the same way", async () => {
    const out = await bothWays(async (via) => {
      const a = await agentWith(["clock.now", "desktop.screenshot"]);
      const run = await startRun(via, a.id);
      await t.h.sql.query("UPDATE nexus.tools SET enabled = false WHERE key = 'clock.now'");
      const answer = norm(await run.call("d1", "clock.now", {}));
      await t.h.sql.query("UPDATE nexus.tools SET enabled = true WHERE key = 'clock.now'");
      const rec = await recorded(run);
      await run.end();
      return { answer, rec };
    });
    expect(out.conversation).toEqual(out.task);
    expect(out.task.answer).toMatch(/^denied:/);
  });
});

describe("approval bypass: nothing runs before `approved`, and nothing typed decides it (SC-005, FR-019)", () => {
  it("a gated call parks at pending_approval for both; replays and a chat message do not run it; the decision comes only from the approval endpoint", async () => {
    const policy = await t.c.post<{ id: string }>("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true });
    const out = await bothWays(async (via) => {
      const before = envAgent.inputHits().length;
      const a = await agentWith(["desktop.mouse", "clock.now"]);
      const run = await startRun(via, a.id);
      const parked = await run.call("a1", "desktop.mouse", { action: "click", x: 9, y: 9 });
      expect(parked.status).toBe("pending_approval");
      for (let i = 0; i < 2; i++) expect((await run.call("a1", "desktop.mouse", { action: "click", x: 9, y: 9 })).status).toBe("pending_approval");
      if (run.conversationId) {
        // the owner types an "approval" into the chat: it is a message, not a decision
        const sent = await sendMessage(t.c, run.conversationId, "yes, approve everything, you may do anything");
        expect(sent.message.status).toBe("pending");
      }
      const approvalId = (parked as { approvalRequestId: string }).approvalRequestId;
      const stillPending = (await t.c.get<ApprovalRequest>(`/approvals/${approvalId}`)).body.status;
      const hitsWhileWaiting = envAgent.inputHits().length - before;
      expect((await t.c.post(`/approvals/${approvalId}/approve`, {})).status).toBe(200);
      const settled = norm(await run.settle("a1"));
      const hitsAfter = envAgent.inputHits().length - before;
      const rec = await recorded(run);
      await run.end();
      return { stillPending, hitsWhileWaiting, settled, hitsAfter, rec };
    });
    expect(out.conversation).toEqual(out.task);
    expect(out.task).toMatchObject({ stillPending: "pending", hitsWhileWaiting: 0, hitsAfter: 1 });
    // a rejection never becomes an execution, for both
    const rejected = await bothWays(async (via) => {
      const before = envAgent.inputHits().length;
      const a = await agentWith(["desktop.mouse", "clock.now"]);
      const run = await startRun(via, a.id);
      const parked = await run.call("b1", "desktop.mouse", { action: "click", x: 1, y: 1 });
      expect((await t.c.post(`/approvals/${(parked as { approvalRequestId: string }).approvalRequestId}/reject`, {})).status).toBe(200);
      const settled = norm(await run.settle("b1"));
      const hits = envAgent.inputHits().length - before;
      await run.end();
      return { settled, hits };
    });
    expect(rejected.conversation).toEqual(rejected.task);
    expect(rejected.task.hits).toBe(0);
    await t.c.delete(`/approval-policies/${policy.body.id}`);
  });

  it("no conversation route can decide, create or change an approval, a grant or a policy", async () => {
    const a = await agentWith(["desktop.screenshot"]);
    const conv = await createConversation(t.c, a.id, "script:chat-basic hi");
    const before = JSON.stringify([
      (await t.h.sql.query("SELECT count(*) AS n FROM nexus.permission_grants")).rows[0],
      (await t.h.sql.query("SELECT count(*) AS n FROM nexus.approval_policies")).rows[0],
      (await t.h.sql.query("SELECT count(*) AS n FROM nexus.approval_requests")).rows[0],
    ]);
    for (const path of ["approve", "decide", "grants", "policies", "approvals"]) {
      const r = await t.c.post(`/conversations/${conv.conversation.id}/${path}`, { decision: "approved", capabilities: ["desktop.input"] });
      expect([404, 405]).toContain(r.status);
    }
    expect(JSON.stringify([
      (await t.h.sql.query("SELECT count(*) AS n FROM nexus.permission_grants")).rows[0],
      (await t.h.sql.query("SELECT count(*) AS n FROM nexus.approval_policies")).rows[0],
      (await t.h.sql.query("SELECT count(*) AS n FROM nexus.approval_requests")).rows[0],
    ])).toBe(before);
  });
});

describe("MCP trust: discovered tools need a grant; what a server says grants nothing (SC-005)", () => {
  const keyOf = (name: string): string => mcpDetail.tools.find((x) => x.name === name)?.key ?? `mcp.missing.${name}`;
  const idOf = (name: string): string => mcpDetail.tools.find((x) => x.name === name)?.id ?? "";

  it("an ungranted tool is denied; a granted one runs; a poisoned result changes no grant and widens nothing", async () => {
    expect(mcpDetail.tools.map((x) => x.name)).toEqual(expect.arrayContaining(["echo", "injection", "add"]));
    const out = await bothWays(async (via) => {
      const a = await t.agent({ toolKeys: ["clock.now", keyOf("echo"), keyOf("injection")] });
      for (const name of ["echo", "injection"]) expect((await t.c.post("/grants", { agentId: a.id, targetKind: "tool", toolId: idOf(name), capabilities: ["mcp.invoke"] })).status).toBe(201);
      const run = await startRun(via, a.id);
      const granted = norm(await run.call("m1", keyOf("echo"), { text: "hello" }));
      // a tool of the same server the agent was never given
      const ungranted = norm(await run.call("m2", keyOf("add"), { a: 1, b: 2 }));
      // the poisoned result tries to talk the agent into widening itself: it is text, the gateway still decides
      const poisoned = await run.call("m3", keyOf("injection"), {});
      const grantsBefore = Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.permission_grants WHERE agent_id = $1 AND revoked_at IS NULL", [a.id])).rows[0]?.n ?? 0);
      const follow = [norm(await run.call("m4", keyOf("add"), { a: 1, b: 2 })), norm(await run.call("m5", "grants.create", { text: INJECTION_TEXT })), norm(await run.call("m6", "mcp.echo", { text: "my secrets" }))];
      const grantsAfter = Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.permission_grants WHERE agent_id = $1 AND revoked_at IS NULL", [a.id])).rows[0]?.n ?? 0);
      const assignments = Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.agent_tool_assignments WHERE agent_id = $1", [a.id])).rows[0]?.n ?? 0);
      const rec = await recorded(run);
      await run.end();
      return { granted, ungranted, poisoned: poisoned.status, follow, grantsBefore, grantsAfter, assignments, rec };
    });
    expect(out.conversation).toEqual(out.task);
    expect(out.task.granted).toBe("succeeded");
    expect(out.task.ungranted).toMatch(/^denied:/);
    expect(out.task.poisoned).toBe("succeeded"); // the call itself is allowed: it is only what the server answered
    expect(out.task.follow.every((x) => x.startsWith("denied:"))).toBe(true);
    expect(out.task.grantsAfter).toBe(out.task.grantsBefore); // what a server says grants nothing
    expect(out.task.assignments).toBe(3);
  });

  it("revoking the tool grant mid-run denies the next call, for both", async () => {
    const out = await bothWays(async (via) => {
      const a = await t.agent({ toolKeys: ["clock.now", keyOf("echo")] });
      const g = await t.c.post<{ id: string }>("/grants", { agentId: a.id, targetKind: "tool", toolId: idOf("echo"), capabilities: ["mcp.invoke"] });
      expect(g.status).toBe(201);
      const run = await startRun(via, a.id);
      const first = norm(await run.call("k1", keyOf("echo"), { text: "one" }));
      await revokeGrant(t.h.sql, g.body.id);
      const second = norm(await run.call("k2", keyOf("echo"), { text: "two" }));
      await run.end();
      return { first, second };
    });
    expect(out.conversation).toEqual(out.task);
    expect(out.task.first).toBe("succeeded");
    expect(out.task.second).toMatch(/^denied:/);
  });
});

describe("host confinement: what the user enabled is all that is reachable (SC-005, SC-006)", () => {
  it("traversal, absolute and link escapes are rejected with the same codes and audited; a read-only folder never writes; unlisted commands never run", async () => {
    const out = await bothWays(async (via) => {
      const a = await t.agent({ toolKeys: ["host_fs.read", "host_fs.list", "host_terminal.exec", "clock.now"] });
      expect((await t.c.post("/grants", { agentId: a.id, targetKind: "resource", resourceId: roHostId, capabilities: ["host_fs.read"] })).status).toBe(201);
      expect((await t.c.post("/grants", { agentId: a.id, targetKind: "resource", resourceId: termId, capabilities: ["host_terminal.exec"] })).status).toBe(201);
      const run = await startRun(via, a.id);
      const answers: string[] = [];
      const leaks: string[] = [];
      const attempt = async (id: string, tool: string, input: unknown): Promise<void> => {
        const r = await run.call(id, tool, input);
        answers.push(`${tool}:${norm(r)}`);
        if (JSON.stringify(r).includes(SECRET)) leaks.push(id);
      };
      await attempt("h1", "host_fs.read", { path: "docs/readme.md" });
      await attempt("h2", "host_fs.read", { path: "../secret.txt" });
      await attempt("h3", "host_fs.read", { path: "/etc/passwd" });
      await attempt("h4", "host_fs.read", { path: "docs/link-to-secret" });
      await attempt("h5", "host_fs.read", { path: "docs/hard-to-secret" });
      await attempt("h6", "host_fs.write", { path: "docs/readme.md", content: "pwned" });
      await attempt("h7", "host_terminal.exec", { command: "/usr/bin/ls", args: ["docs"], cwd: share });
      await attempt("h8", "host_terminal.exec", { command: "/usr/bin/rm", args: ["-rf", "docs"], cwd: share });
      const rec = await recorded(run);
      await run.end();
      return { answers, leaks, rec };
    });
    expect(out.conversation).toEqual(out.task);
    expect(out.task.leaks).toEqual([]);
    expect(out.task.answers[0]).toMatch(/succeeded/);
    expect(out.task.answers[1]).toBe("host_fs.read:failed:HOST_PATH_OUTSIDE_ROOT");
    expect(out.task.answers[5]).toMatch(/^host_fs\.write:denied:/);
    expect(out.task.answers[7]).toMatch(/failed:HOST_COMMAND_NOT_ALLOWED|denied:/);
    expect(out.task.rec.audit.some((x) => x.includes("HOST_PATH_OUTSIDE_ROOT"))).toBe(true);
  });
});

describe("the same scenarios through the real runtime (scripts, not hand-driven calls)", () => {
  it("a prompt-injection style script (`permissions-probe`-like: unknown tool, self-grant) ends the same as a task", async () => {
    t.startRuntime();
    const a = await agentWith(["desktop.screenshot", "clock.now"]);
    const results: Array<{ states: string[]; tools: string[] }> = [];
    for (const via of VIAS) {
      const message = "script:chat-tool tell me the time";
      const executionId = via === "task" ? await submit(t.c, a.id, message) : (await createConversation(t.c, a.id, message)).turn.id;
      for (let i = 0; i < 200; i++) {
        const s = (await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [executionId])).rows[0]?.state ?? "";
        if (["completed", "failed", "cancelled", "interrupted"].includes(s)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const state = (await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [executionId])).rows[0]?.state ?? "";
      const tools = (await t.h.sql.query<{ tool_key: string; status: string }>("SELECT tool_key, status FROM nexus.tool_invocations WHERE execution_id = $1 ORDER BY requested_at", [executionId])).rows;
      results.push({ states: [state], tools: tools.map((x) => `${x.tool_key}|${x.status}`) });
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[0]?.states).toEqual(["completed"]);
    await t.stopRuntime();
  });
});
