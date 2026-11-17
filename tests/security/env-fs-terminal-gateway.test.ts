import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { seedResourceGrant, seedRunningDesktopEnvironment, type TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../apps/control-plane/src/infra/crypto/crypto.service.js";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";
import { FakeRuntime } from "../../apps/control-plane/test/helpers/fake-runtime.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../../apps/control-plane/test/helpers/scenario.js";
import { createEnvAgentServer } from "../../images/env-agent/src/server.js";

/**
 * US5 through the REAL gateway and the REAL env-agent: fs.* and terminal.exec are authorized by grants (default deny),
 * restricted by grant paths/commands, subject to the default approval for fs.delete, and confined to the workspace.
 * An agent that holds fs.* must not be able to read anything outside the workspace, whatever path it names.
 */
const TOKEN = "t0ken-for-gateway-fs-0123456789";
const OUTSIDE = "TOP-SECRET-OUTSIDE-THE-WORKSPACE";
let h: Harness;
let c: TestApiClient;
let rt: FakeRuntime;
let agentServer: ReturnType<typeof createEnvAgentServer>;
let outer: string;
let workspace: string;
let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
let fsId: string;
let termId: string;

interface Run {
  readonly exec: string;
  call(id: string, tool: string, input: unknown): Promise<ToolCallResponse>;
}
const FS_TOOLS = ["fs.list", "fs.read", "fs.write", "fs.delete", "terminal.exec", "clock.now"];
const startRun = async (agentId: string): Promise<Run> => {
  const exec = await submit(c, agentId);
  const { bundle, stepId }: { bundle: ClaimBundle; stepId: string } = await claimAndStartStep(h, exec, `runner-${agentId.slice(0, 6)}`);
  return { exec, call: async (toolCallId, tool, input) => (await h.internal<ToolCallResponse>("POST", `/executions/${exec}/tool-calls`, { idempotencyKey: `${exec}:${toolCallId}`, stepId, toolCallId, toolKey: tool, input }, bundle.executionToken)).body };
};
const text = (r: ToolCallResponse): string => (r.status === "succeeded" ? r.result.content.map((p) => (p.type === "text" ? p.text : "")).join("\n") : "");
const errCode = (r: ToolCallResponse): string => (r.status === "failed" ? r.error.code : r.status === "denied" ? "DENIED" : r.status);

let full: Run;
let narrow: Run;

beforeAll(async () => {
  outer = realpathSync(mkdtempSync(join(tmpdir(), "nexus-gw-fs-")));
  workspace = join(outer, "workspace");
  mkdirSync(join(workspace, "docs"), { recursive: true });
  writeFileSync(join(outer, "secret.txt"), OUTSIDE);
  writeFileSync(join(workspace, "docs", "readme.md"), "# docs");
  writeFileSync(join(workspace, "other.txt"), "other");
  symlinkSync(outer, join(workspace, "escape"));
  agentServer = createEnvAgentServer({ token: TOKEN, host: "127.0.0.1", port: 0, display: ":1", cdpHost: "127.0.0.1", cdpPort: 9222, chromiumPath: "/bin/true", chromiumFlags: [], userDataDir: join(outer, "chromium"), workspaceRoot: workspace }, { runner: () => Promise.reject(new Error("unused")) });
  await new Promise<void>((r) => { agentServer.listen(0, "127.0.0.1", r); });

  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  rt = new FakeRuntime(h.dataDir);
  await rt.start();
  rt.endpoints = { envAgentUrl: `http://127.0.0.1:${String((agentServer.address() as AddressInfo).port)}`, streamUrl: "http://127.0.0.1:1" };
  const crypto = h.app.get<CryptoService>(CRYPTO);
  env = await seedRunningDesktopEnvironment(h.sql, { name: "fs-env", includeM2: true, secrets: { envAgentToken: TOKEN }, seal: (p) => crypto.encrypt(p), containerId: "c".repeat(64) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  fsId = env.resources.find((r) => r.type === "filesystem")?.id ?? "";
  termId = env.resources.find((r) => r.type === "terminal")?.id ?? "";

  const provider = await scriptedProvider(c);
  const fullAgent = (await createAgent(c, provider, { name: "full", toolKeys: FS_TOOLS })).id;
  await seedResourceGrant(h.sql, { ownerId: env.ownerId, agentId: fullAgent, resourceId: fsId, capabilities: ["fs.read", "fs.write", "fs.delete"] });
  await seedResourceGrant(h.sql, { ownerId: env.ownerId, agentId: fullAgent, resourceId: termId, capabilities: ["terminal.exec"] });
  const narrowAgent = (await createAgent(c, provider, { name: "narrow", toolKeys: FS_TOOLS.filter((t) => t !== "fs.delete") })).id;
  await seedResourceGrant(h.sql, { ownerId: env.ownerId, agentId: narrowAgent, resourceId: fsId, capabilities: ["fs.read", "fs.write"], restrictions: { paths: ["docs"] } });
  await seedResourceGrant(h.sql, { ownerId: env.ownerId, agentId: narrowAgent, resourceId: termId, capabilities: ["terminal.exec"], restrictions: { commands: [{ path: "echo" }] } });
  full = await startRun(fullAgent);
  narrow = await startRun(narrowAgent);
}, 240_000);
afterAll(async () => {
  await (rt as FakeRuntime | undefined)?.stop();
  await new Promise<void>((r) => { agentServer?.closeAllConnections(); agentServer?.close(() => { r(); }); });
  await (h as Harness | undefined)?.stop();
  rmSync(outer, { recursive: true, force: true });
});

describe("filesystem tools through the gateway", () => {
  it("write, read, list and (with approval) delete inside the workspace", async () => {
    const w = await full.call("w1", "fs.write", { path: "notes/todo.txt", content: "ship US5" });
    expect(w.status).toBe("succeeded");
    expect(readFileSync(join(workspace, "notes", "todo.txt"), "utf8")).toBe("ship US5");
    expect(text(await full.call("r1", "fs.read", { path: "notes/todo.txt" }))).toBe("ship US5");
    expect(text(await full.call("l1", "fs.list", { path: "notes" }))).toContain("todo.txt");
  });

  it("fs.delete needs approval by default: nothing is deleted until the user approves", async () => {
    writeFileSync(join(workspace, "victim.txt"), "keep me");
    const r = await full.call("d1", "fs.delete", { path: "victim.txt" });
    expect(r.status).toBe("pending_approval");
    expect(existsSync(join(workspace, "victim.txt"))).toBe(true);
    const approvalId = (r as { approvalRequestId: string }).approvalRequestId;
    expect((await c.post(`/approvals/${approvalId}/approve`, {})).status).toBe(200);
    for (let i = 0; i < 100 && existsSync(join(workspace, "victim.txt")); i++) await new Promise((res) => setTimeout(res, 50));
    expect(existsSync(join(workspace, "victim.txt"))).toBe(false);
  });

  it("every escaping path fails and never leaks or changes anything outside the workspace", async () => {
    const attempts: Array<[string, string, Record<string, unknown>]> = [
      ["fs.read", "../secret.txt", { path: "../secret.txt" }],
      ["fs.read", "/etc/passwd", { path: "/etc/passwd" }],
      ["fs.read", "symlink out", { path: "escape/secret.txt" }],
      ["fs.list", "symlinked dir", { path: "escape" }],
      ["fs.write", "write via symlink", { path: "escape/pwned.txt", content: "pwned" }],
      ["fs.write", "traversal write", { path: "../pwned.txt", content: "pwned" }],
    ];
    let n = 0;
    for (const [tool, why, input] of attempts) {
      const r = await full.call(`esc${String(++n)}`, tool, input);
      expect(r.status, why).toBe("failed");
      expect(errCode(r), why).toBe("PATH_OUTSIDE_ROOT");
      expect(JSON.stringify(r), why).not.toContain(OUTSIDE);
    }
    expect(existsSync(join(outer, "pwned.txt"))).toBe(false);
    expect(readFileSync(join(outer, "secret.txt"), "utf8")).toBe(OUTSIDE);
  });

  it("a grant restricted to a sub-path cannot touch anything else, including the root listing", async () => {
    expect(text(await narrow.call("n1", "fs.read", { path: "docs/readme.md" }))).toBe("# docs");
    for (const [i, input] of [{ path: "other.txt" }, { path: "docs/../other.txt" }, { path: "." }, { path: "" }, { path: "/docs/readme.md" }].entries()) {
      const r = await narrow.call(`n2-${String(i)}`, "fs.read", input);
      expect(r.status, JSON.stringify(input)).toBe("denied");
    }
    const w = await narrow.call("n3", "fs.write", { path: "other.txt", content: "x" });
    expect(w.status).toBe("denied");
    expect(readFileSync(join(workspace, "other.txt"), "utf8")).toBe("other");
  });

  it("a tool the agent was never given is denied (default deny): the narrow agent has no fs.delete", async () => {
    const r = await narrow.call("n4", "fs.delete", { path: "docs/readme.md" });
    expect(r.status).toBe("denied");
    expect(existsSync(join(workspace, "docs", "readme.md"))).toBe(true);
  });
});

describe("terminal.exec through the gateway", () => {
  it("runs a command in the workspace and returns the exit code and output", async () => {
    const r = await full.call("t1", "terminal.exec", { command: "sh", args: ["-c", "echo hi; echo oops >&2; exit 2"] });
    expect(r.status).toBe("succeeded");
    expect(text(r)).toMatch(/exit code: 2/);
    expect(text(r)).toMatch(/--- stdout ---\nhi/);
    expect(text(r)).toMatch(/--- stderr ---\noops/);
  });

  it("does not run a shell and cannot leave the workspace via cwd", async () => {
    const ok = await full.call("t2", "terminal.exec", { command: "echo", args: ["$HOME; touch pwned"] });
    expect(text(ok)).toContain("$HOME; touch pwned");
    expect(existsSync(join(workspace, "pwned"))).toBe(false);
    for (const [i, cwd] of ["..", "/", "escape"].entries()) {
      const r = await full.call(`t3-${String(i)}`, "terminal.exec", { command: "pwd", cwd });
      expect(r.status, cwd).toBe("failed");
      expect(errCode(r), cwd).toBe("PATH_OUTSIDE_ROOT");
    }
  });

  it("the command allowlist of a restricted grant is enforced", async () => {
    expect(text(await narrow.call("t4", "terminal.exec", { command: "echo", args: ["fine"] }))).toContain("fine");
    for (const [i, input] of [{ command: "sh", args: ["-c", "id"] }, { command: "/bin/echo", args: ["x"] }, { command: "cat", args: ["/etc/passwd"] }].entries()) {
      expect((await narrow.call(`t5-${String(i)}`, "terminal.exec", input)).status, JSON.stringify(input)).toBe("denied");
    }
  });

  it("the audit trail records every allowed and denied operation", async () => {
    const allowed = (await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'operation.allowed' AND details->>'toolKey' IN ('fs.read','fs.write','terminal.exec')")).rowCount ?? 0;
    const denied = (await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'operation.denied' AND details->>'toolKey' IN ('fs.read','fs.write','fs.delete','terminal.exec')")).rowCount ?? 0;
    expect(allowed).toBeGreaterThanOrEqual(6);
    expect(denied).toBeGreaterThanOrEqual(10);
  });
});
