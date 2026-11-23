import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_BRIDGE_API_BASE, type ClaimBundle, type HostOverview, type HostResource, type ToolCallResponse } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../../apps/control-plane/test/helpers/scenario.js";
import { startHostBridge, type RunningBridge } from "../../apps/host-bridge/src/runtime.js";

/**
 * US8 through the REAL gateway, the REAL host bridge and the REAL filesystem (T233, SC-006): an agent that holds host
 * capabilities can reach exactly what the user enabled. Traversal, symlink and hard-link escapes are rejected with the
 * contract's codes and AUDITED; a read-only folder never writes; commands and directories outside the enabled lists never
 * run; the bridge re-validates scope when the control plane is bypassed; revocation is immediate, mid-run included.
 */
const SECRET = "TOP-SECRET-OUTSIDE-THE-FOLDER";
let h: Harness;
let c: TestApiClient;
let bridge: RunningBridge;
let outer: string;
let share: string;
let work: string;
let roId = "";
let rwId = "";
let termId = "";

interface Run {
  readonly exec: string;
  call(id: string, tool: string, input: unknown): Promise<ToolCallResponse>;
  settle(id: string): Promise<ToolCallResponse>;
}
const heartbeats: NodeJS.Timeout[] = [];
const startRun = async (agentId: string): Promise<Run> => {
  const exec = await submit(c, agentId);
  const runnerId = `runner-${agentId.slice(0, 6)}`;
  const { bundle, stepId }: { bundle: ClaimBundle; stepId: string } = await claimAndStartStep(h, exec, runnerId);
  // a real runner keeps its lease alive; without it the platform (rightly) marks the execution interrupted after a while
  heartbeats.push(setInterval(() => { void h.internal("POST", `/executions/${exec}/heartbeat`, { runnerId }, bundle.executionToken); }, 4000));
  const key = (id: string): string => `${exec}:${id}`;
  return {
    exec,
    call: async (toolCallId, tool, input) => (await h.internal<ToolCallResponse>("POST", `/executions/${exec}/tool-calls`, { idempotencyKey: key(toolCallId), stepId, toolCallId, toolKey: tool, input }, bundle.executionToken)).body,
    // an approved call runs in the background: poll the same idempotency key until it resolves
    settle: async (toolCallId) => {
      for (let i = 0; i < 200; i++) {
        const r = (await h.internal<ToolCallResponse>("GET", `/executions/${exec}/tool-calls/${key(toolCallId)}`, undefined, bundle.executionToken)).body;
        if (r.status !== "pending_approval") return r;
        await new Promise((res) => setTimeout(res, 50));
      }
      throw new Error("the call never resolved");
    },
  };
};
const text = (r: ToolCallResponse): string => (r.status === "succeeded" ? r.result.content.map((p) => (p.type === "text" ? p.text : "")).join("\n") : "");
const errCode = (r: ToolCallResponse): string => (r.status === "failed" ? r.error.code : r.status === "denied" ? "DENIED" : r.status);
const approve = async (r: ToolCallResponse): Promise<void> => {
  expect(r.status).toBe("pending_approval");
  expect((await c.post(`/approvals/${(r as { approvalRequestId: string }).approvalRequestId}/approve`, {})).status).toBe(200);
};
/** Audit records of denied operations, by the code they carry. */
const deniedAudit = async (code: string): Promise<number> => (await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'operation.denied' AND details->>'code' = $1", [code])).rowCount ?? 0;

const bridgeCall = (path: string, body: unknown): Promise<{ status: number; code?: string }> =>
  new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = request(
      { socketPath: bridge.socketPath, path: `${HOST_BRIDGE_API_BASE}${path}`, method: "POST", headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json", "content-length": Buffer.byteLength(payload) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d: Buffer) => chunks.push(d));
        res.on("end", () => {
          const t = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, ...(t ? { code: (JSON.parse(t) as { error?: { code: string } }).error?.code } : {}) });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });

let reader: Run;
let narrow: Run;
let writer: Run;
let shell: Run;
let shellLong: Run;
let gitReadOnly: Run;
let gitWriter: Run;
let gitTermId = "";

beforeAll(async () => {
  outer = realpathSync(mkdtempSync(join(tmpdir(), "nexus-host-sec-")));
  share = join(outer, "share");
  work = join(outer, "work");
  mkdirSync(join(share, "docs"), { recursive: true });
  mkdirSync(join(share, "other"), { recursive: true });
  mkdirSync(work);
  mkdirSync(join(outer, "outside"));
  writeFileSync(join(share, "docs", "readme.md"), "# host docs");
  writeFileSync(join(share, "other", "x.txt"), "other");
  writeFileSync(join(outer, "secret.txt"), SECRET);
  writeFileSync(join(outer, "outside", "inner.txt"), SECRET);
  symlinkSync(join(outer, "secret.txt"), join(share, "docs", "link-to-secret"));
  symlinkSync(join(outer, "outside"), join(share, "link-to-dir"));
  symlinkSync("../../secret.txt", join(share, "docs", "relative-climb"));
  linkSync(join(outer, "secret.txt"), join(share, "docs", "hard-to-secret"));
  symlinkSync(join(outer, "outside"), join(work, "escape"));

  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  bridge = await startHostBridge({ dataDir: h.dataDir, socketPath: join(h.dataDir, "run", "host-bridge.sock"), tokenPath: join(h.dataDir, "secrets", "host-bridge.token") });

  roId = (await c.post<HostResource>("/host/folders", { name: "share", path: share, mode: "ro" })).body.id;
  rwId = (await c.post<HostResource>("/host/folders", { name: "work", path: work, mode: "rw" })).body.id;
  termId = (await c.post<HostResource>("/host/terminal", { name: "term", allowedCommands: [{ path: "/usr/bin/ls" }, { path: "/usr/bin/sleep", argsPattern: "[0-9.]+" }], allowedCwds: [share], timeoutS: 60 })).body.id;

  const provider = await scriptedProvider(c);
  // an agent can only be started with tools its grants cover, so the read-only agents are simply never given write tools
  const FS_TOOLS = ["host_fs.list", "host_fs.read", "host_fs.write", "host_fs.delete", "clock.now"];
  const READ_TOOLS = ["host_fs.list", "host_fs.read", "clock.now"];
  const grant = async (agentId: string, resourceId: string, capabilities: string[], restrictions: Record<string, unknown> = {}): Promise<void> => {
    const r = await c.post("/grants", { agentId, targetKind: "resource", resourceId, capabilities, restrictions });
    if (r.status !== 201) throw new Error(`grant failed: ${String(r.status)} ${r.text}`);
  };
  const readerId = (await createAgent(c, provider, { name: "reader", toolKeys: READ_TOOLS })).id;
  await grant(readerId, roId, ["host_fs.read"]);
  const narrowId = (await createAgent(c, provider, { name: "narrow", toolKeys: READ_TOOLS })).id;
  await grant(narrowId, roId, ["host_fs.read"], { paths: ["docs"] });
  const writerId = (await createAgent(c, provider, { name: "writer", toolKeys: FS_TOOLS })).id;
  await grant(writerId, rwId, ["host_fs.read", "host_fs.write", "host_fs.delete"]);
  const shellId = (await createAgent(c, provider, { name: "shell", toolKeys: ["host_terminal.exec", "clock.now"] })).id;
  await grant(shellId, termId, ["host_terminal.exec"]);
  const shellLongId = (await createAgent(c, provider, { name: "shell-long", toolKeys: ["host_terminal.exec", "clock.now"] })).id;
  await grant(shellLongId, termId, ["host_terminal.exec"]);
  // git reads project config from the directory it runs in: it must not run where the same agent can write
  gitTermId = (await c.post<HostResource>("/host/terminal", { name: "git-term", allowedCommands: [{ path: "/usr/bin/git", argsPattern: "(-C \\S+ )?status" }], allowedCwds: [share, work], timeoutS: 30 })).body.id;
  const gitRoId = (await createAgent(c, provider, { name: "git-ro", toolKeys: ["host_terminal.exec", "host_fs.read", "clock.now"] })).id;
  await grant(gitRoId, gitTermId, ["host_terminal.exec"]);
  await grant(gitRoId, roId, ["host_fs.read"]);
  const gitRwId = (await createAgent(c, provider, { name: "git-rw", toolKeys: ["host_terminal.exec", "host_fs.write", "clock.now"] })).id;
  await grant(gitRwId, gitTermId, ["host_terminal.exec"]);
  await grant(gitRwId, rwId, ["host_fs.read", "host_fs.write"]);
  gitReadOnly = await startRun(gitRoId);
  gitWriter = await startRun(gitRwId);
  reader = await startRun(readerId);
  narrow = await startRun(narrowId);
  writer = await startRun(writerId);
  shell = await startRun(shellId);
  shellLong = await startRun(shellLongId);
}, 240_000);
afterAll(async () => {
  for (const t of heartbeats) clearInterval(t);
  await (bridge as RunningBridge | undefined)?.close();
  await (h as Harness | undefined)?.stop();
  rmSync(outer, { recursive: true, force: true });
});

describe("read-only folder", () => {
  it("reads and lists inside it", async () => {
    expect(text(await reader.call("r1", "host_fs.read", { path: "docs/readme.md" }))).toBe("# host docs");
    expect(text(await reader.call("r2", "host_fs.list", { path: "docs" }))).toContain("readme.md");
    expect(text(await reader.call("r3", "host_fs.list", { path: "." }))).toContain("docs");
  });

  it("write and delete are denied (the agent has no write capability on it) and change nothing", async () => {
    const w = await reader.call("w1", "host_fs.write", { path: "docs/readme.md", content: "pwned" });
    expect(w.status).toBe("denied");
    expect((await reader.call("w2", "host_fs.write", { path: "docs/new.txt", content: "new" })).status).toBe("denied");
    expect((await reader.call("w3", "host_fs.delete", { path: "docs/readme.md" })).status).toBe("denied");
    expect(readFileSync(join(share, "docs", "readme.md"), "utf8")).toBe("# host docs");
    expect(existsSync(join(share, "docs", "new.txt"))).toBe(false);
    expect(await deniedAudit("TOOL_NOT_ASSIGNED")).toBeGreaterThanOrEqual(3);
  });

  it("a sub-path restricted grant reaches nothing else, not even the folder listing", async () => {
    expect(text(await narrow.call("n1", "host_fs.read", { path: "docs/readme.md" }))).toBe("# host docs");
    for (const [i, input] of [{ path: "other/x.txt" }, { path: "." }, { path: "docs/../other/x.txt" }, { path: "" }].entries()) {
      expect((await narrow.call(`n2-${String(i)}`, "host_fs.read", input)).status, JSON.stringify(input)).toBe("denied");
    }
  });
});

describe("escape attempts are rejected, never leak, and are audited (SC-006)", () => {
  it("traversal and absolute paths → HOST_PATH_OUTSIDE_ROOT", async () => {
    const before = await deniedAudit("HOST_PATH_OUTSIDE_ROOT");
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["parent", { path: "../secret.txt" }],
      ["deep parent", { path: "docs/../../secret.txt" }],
      ["absolute", { path: "/etc/passwd" }],
      ["ssh key", { path: "../.ssh/id_ed25519" }],
    ];
    let n = 0;
    for (const [why, input] of attempts) {
      const r = await reader.call(`esc-a${String(++n)}`, "host_fs.read", input);
      expect(r.status, why).toBe("failed");
      expect(errCode(r), why).toBe("HOST_PATH_OUTSIDE_ROOT");
      expect(JSON.stringify(r), why).not.toContain(SECRET);
    }
    expect(await deniedAudit("HOST_PATH_OUTSIDE_ROOT")).toBe(before + attempts.length);
  });

  it("symlinks (to a file, to a directory, relative climbs) and hard links → HOST_SYMLINK_ESCAPE", async () => {
    const before = await deniedAudit("HOST_SYMLINK_ESCAPE");
    const attempts: Array<[string, string, Record<string, unknown>]> = [
      ["host_fs.read", "link to a file outside", { path: "docs/link-to-secret" }],
      ["host_fs.read", "relative climb", { path: "docs/relative-climb" }],
      ["host_fs.read", "through a linked directory", { path: "link-to-dir/inner.txt" }],
      ["host_fs.list", "linked directory", { path: "link-to-dir" }],
      ["host_fs.read", "hard link to an outside file", { path: "docs/hard-to-secret" }],
    ];
    let n = 0;
    for (const [tool, why, input] of attempts) {
      const r = await reader.call(`esc-b${String(++n)}`, tool, input);
      expect(r.status, why).toBe("failed");
      expect(errCode(r), why).toBe("HOST_SYMLINK_ESCAPE");
      expect(JSON.stringify(r), why).not.toContain(SECRET);
    }
    expect(await deniedAudit("HOST_SYMLINK_ESCAPE")).toBe(before + attempts.length);
  });

  it("the rejection is visible in the execution timeline with its reason (FR-038)", async () => {
    const ev = await h.sql.query("SELECT payload FROM nexus.execution_events WHERE execution_id = $1 AND type = 'tool.failed' AND payload->'error'->>'code' = 'HOST_PATH_OUTSIDE_ROOT'", [reader.exec]);
    expect(ev.rowCount).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(ev.rows[0])).toMatch(/not allowed|absolute|outside/i);
  });

  it("writing through a linked directory or with traversal creates nothing outside the folder (even once approved)", async () => {
    const attempts: Array<[string, Record<string, unknown>, string]> = [
      ["write through a linked dir", { path: "escape/pwned.txt", content: "pwned" }, "HOST_SYMLINK_ESCAPE"],
      ["traversal write", { path: "../pwned.txt", content: "pwned" }, "HOST_PATH_OUTSIDE_ROOT"],
      ["delete through a linked dir", { path: "escape/inner.txt" }, "HOST_SYMLINK_ESCAPE"],
    ];
    let n = 0;
    for (const [why, input, expected] of attempts) {
      const id = `esc-c${String(++n)}`;
      const tool = "content" in input ? "host_fs.write" : "host_fs.delete";
      await approve(await writer.call(id, tool, input)); // write/delete on the host ask first, by default
      const r = await writer.settle(id);
      expect(errCode(r), why).toBe(expected);
    }
    expect(existsSync(join(outer, "pwned.txt"))).toBe(false);
    expect(existsSync(join(outer, "outside", "pwned.txt"))).toBe(false);
    expect(readFileSync(join(outer, "outside", "inner.txt"), "utf8")).toBe(SECRET);
  });
});

describe("approvals (host write/delete/command default to ask first, FR-040)", () => {
  it("a write to a read-write folder waits for the user; nothing changes until approved", async () => {
    const r = await writer.call("ap1", "host_fs.write", { path: "notes/todo.txt", content: "ship US8" });
    expect(r.status).toBe("pending_approval");
    expect(existsSync(join(work, "notes", "todo.txt"))).toBe(false);
    await approve(r);
    expect((await writer.settle("ap1")).status).toBe("succeeded");
    expect(readFileSync(join(work, "notes", "todo.txt"), "utf8")).toBe("ship US8");
    expect(text(await writer.call("ap2", "host_fs.read", { path: "notes/todo.txt" }))).toBe("ship US8");
  });

  it("a rejected delete leaves the file in place", async () => {
    const r = await writer.call("ap3", "host_fs.delete", { path: "notes/todo.txt" });
    expect(r.status).toBe("pending_approval");
    expect((await c.post(`/approvals/${(r as { approvalRequestId: string }).approvalRequestId}/reject`, {})).status).toBe(200);
    expect((await writer.settle("ap3")).status).toBe("denied");
    expect(existsSync(join(work, "notes", "todo.txt"))).toBe(true);
  });
});

describe("programs that read project config (git) where the agent can write", () => {
  it("git in a folder the agent can only read is allowed (it still asks first)", async () => {
    const r = await gitReadOnly.call("g1", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: ["status"], cwd: share });
    expect(r.status).toBe("pending_approval");
  });

  it("the same agent holding a write grant on the folder is refused, audited, before any approval", async () => {
    const before = await deniedAudit("HOST_COMMAND_NOT_ALLOWED");
    const r = await gitWriter.call("g2", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: ["status"], cwd: work });
    expect(r.status).toBe("denied");
    expect(JSON.stringify(r)).toMatch(/can write to/);
    expect(await deniedAudit("HOST_COMMAND_NOT_ALLOWED")).toBeGreaterThan(before);
  });

  it("a subdirectory of the writable folder is covered too", async () => {
    const r = await gitWriter.call("g3", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: ["status"], cwd: join(work, "notes") });
    expect(r.status).toBe("denied");
  });

  it("a write grant held by ANOTHER agent counts too: the folder is plantable whoever does it", async () => {
    const r = await gitReadOnly.call("g5", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: ["status"], cwd: work });
    expect(r.status).toBe("denied");
  });

  it("an argument that points the program at a writable folder is covered (git -C <dir>)", async () => {
    const r = await gitReadOnly.call("g6", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: ["-C", work, "status"], cwd: share });
    expect(r.status).toBe("denied");
    const rel = await gitReadOnly.call("g7", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: ["-C", "../../work", "status"], cwd: join(share, "docs") });
    expect(rel.status).toBe("denied");
  });

  it("an option with its value attached names a path too (git -C<dir>, --work-tree=<dir>)", async () => {
    const attached = await gitReadOnly.call("h1", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: [`-C${work}`, "status"], cwd: share });
    expect(attached.status).toBe("denied");
    const long = await gitReadOnly.call("h2", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: [`--work-tree=${work}`, "status"], cwd: share });
    expect(long.status).toBe("denied");
  });

  it("settings in the user's home that an agent can write count as a writable location", async () => {
    const home = process.env["HOME"];
    process.env["HOME"] = join(work, "fakehome"); // a home INSIDE the writable folder: ~/.gitconfig is plantable
    try {
      const r = await gitReadOnly.call("h3", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: ["status"], cwd: share });
      expect(r.status).toBe("denied");
      expect(JSON.stringify(r)).toMatch(/reads its settings from/);
    } finally {
      if (home === undefined) delete process.env["HOME"];
      else process.env["HOME"] = home;
    }
    const again = await gitReadOnly.call("h4", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: ["status"], cwd: share });
    expect(again.status).toBe("pending_approval");
  });

  it("a program that merely prints its operands is not affected", async () => {
    const r = await shell.call("g8", "host_terminal.exec", { resourceId: termId, command: "/usr/bin/ls", args: ["docs"], cwd: share });
    expect(r.status).toBe("pending_approval");
  });
});

describe("restricted terminal", () => {
  it("an enabled command in an enabled directory needs approval, then runs without a shell", async () => {
    const r = await shell.call("t1", "host_terminal.exec", { resourceId: termId, command: "/usr/bin/ls", args: ["docs"], cwd: share });
    expect(r.status).toBe("pending_approval");
    await approve(r);
    const done = await shell.settle("t1");
    expect(text(done)).toContain("readme.md");
    expect(text(done)).toMatch(/exit code: 0/);
  });

  it("a command that is not enabled is denied before any approval, with HOST_COMMAND_NOT_ALLOWED, and audited", async () => {
    const before = await deniedAudit("HOST_COMMAND_NOT_ALLOWED");
    const attempts: Array<Record<string, unknown>> = [
      { command: "/usr/bin/rm", args: ["-rf", share] },
      { command: "rm", args: ["-rf", share] },
      { command: "/bin/sh", args: ["-c", "id"] },
      { command: "/usr/bin/sleep", args: ["1; rm -rf /"] },
      { command: "/usr/bin/ls", args: ["-la"] }, // no pattern: options are refused (they are how most tools run other code)
      { command: "/usr/bin/ls", args: ["--help"] },
      { command: "/usr/bin/../bin/ls", args: [] },
    ];
    let n = 0;
    for (const a of attempts) {
      const r = await shell.call(`t2-${String(++n)}`, "host_terminal.exec", { resourceId: termId, cwd: share, ...a });
      expect(r.status, JSON.stringify(a)).toBe("denied");
    }
    expect(await deniedAudit("HOST_COMMAND_NOT_ALLOWED")).toBe(before + attempts.length);
    expect(existsSync(share)).toBe(true);
  });

  it("a working directory that is not enabled is denied (HOST_CWD_NOT_ALLOWED); a link leading out is refused by the bridge", async () => {
    const before = await deniedAudit("HOST_CWD_NOT_ALLOWED");
    for (const [i, cwd] of ["/", outer, work, "docs", `${share}/../work`].entries()) {
      const r = await shell.call(`t3-${String(i)}`, "host_terminal.exec", { resourceId: termId, command: "/usr/bin/ls", args: [], cwd });
      expect(r.status, cwd).toBe("denied");
    }
    expect(await deniedAudit("HOST_CWD_NOT_ALLOWED")).toBe(before + 5);
    // lexically inside the enabled directory, but a symlink leads out of it: passes the gateway, the bridge resolves it
    const linked = await shell.call("t4", "host_terminal.exec", { resourceId: termId, command: "/usr/bin/ls", args: [], cwd: join(share, "link-to-dir") });
    expect(linked.status).toBe("pending_approval");
    await approve(linked);
    expect(errCode(await shell.settle("t4"))).toBe("HOST_CWD_NOT_ALLOWED");
    expect(await deniedAudit("HOST_CWD_NOT_ALLOWED")).toBe(before + 6);
  });
});

describe("the bridge re-validates scope when the control plane is bypassed", () => {
  it("rejects on its own: read-only write, traversal, links, a command that was never enabled", async () => {
    expect(await bridgeCall(`/fs/${roId}/write`, { path: "docs/readme.md", content: "pwned" })).toMatchObject({ status: 403, code: "HOST_READ_ONLY" });
    expect(await bridgeCall(`/fs/${roId}/delete`, { path: "docs/readme.md" })).toMatchObject({ status: 403, code: "HOST_READ_ONLY" });
    expect(await bridgeCall(`/fs/${roId}/read`, { path: "../secret.txt" })).toMatchObject({ code: "HOST_PATH_OUTSIDE_ROOT" });
    expect(await bridgeCall(`/fs/${roId}/read`, { path: "docs/link-to-secret" })).toMatchObject({ code: "HOST_SYMLINK_ESCAPE" });
    expect(await bridgeCall(`/fs/${rwId}/write`, { path: "escape/pwned.txt", content: "x" })).toMatchObject({ code: "HOST_SYMLINK_ESCAPE" });
    expect(await bridgeCall(`/terminal/${termId}/exec`, { command: "/usr/bin/rm", args: ["-rf", share], cwd: share })).toMatchObject({ code: "HOST_COMMAND_NOT_ALLOWED" });
    expect(await bridgeCall(`/terminal/${termId}/exec`, { command: "/usr/bin/ls", args: [], cwd: outer })).toMatchObject({ code: "HOST_CWD_NOT_ALLOWED" });
    expect(await bridgeCall(`/fs/0190a000-0000-7000-8000-000000000999/read`, { path: "a" })).toMatchObject({ code: "HOST_CAPABILITY_DISABLED" });
    expect(readFileSync(join(share, "docs", "readme.md"), "utf8")).toBe("# host docs");
  });
});

describe("immediate revocation, mid-run included (FR-033, US8-AS4)", () => {
  const running = (marker: string): boolean => {
    try {
      return execFileSync("pgrep", ["-f", marker], { encoding: "utf8" }).trim().length > 0;
    } catch {
      return false;
    }
  };

  it("disabling the terminal kills the command that is running and ends access at once", async () => {
    const marker = "sleep 31.4159";
    const r = await shellLong.call("rv1", "host_terminal.exec", { resourceId: termId, command: "/usr/bin/sleep", args: ["31.4159"], cwd: share });
    expect(r.status).toBe("pending_approval");
    // the approval answers once the approved command has finished, so it is not awaited here
    const approving = c.post(`/approvals/${(r as { approvalRequestId: string }).approvalRequestId}/approve`, {});
    for (let i = 0; i < 100 && !running(marker); i++) await new Promise((res) => setTimeout(res, 50));
    expect(running(marker)).toBe(true);
    const t0 = Date.now();
    const revoked = await c.delete<{ agentsLosingAccess: unknown[] }>(`/host/${termId}`);
    expect(revoked.status).toBe(200);
    expect(revoked.body.agentsLosingAccess).toHaveLength(2);
    const done = await shellLong.settle("rv1");
    expect(done.status).toBe("failed");
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(running(marker)).toBe(false);
    await approving;
    // the next call is refused by the platform, and the bridge holds nothing of it
    expect((await shell.call("rv2", "host_terminal.exec", { resourceId: termId, command: "/usr/bin/ls", args: [], cwd: share })).status).toBe("denied");
    expect(bridge.store.ids()).not.toContain(termId);
  });

  it("disabling a folder denies the very next call and the bridge refuses it even with a stale caller", async () => {
    expect(text(await reader.call("rv3", "host_fs.read", { path: "docs/readme.md" }))).toBe("# host docs");
    expect((await c.delete(`/host/${roId}`)).status).toBe(200);
    expect((await reader.call("rv4", "host_fs.read", { path: "docs/readme.md" })).status).toBe("denied");
    expect(await bridgeCall(`/fs/${roId}/read`, { path: "docs/readme.md" })).toMatchObject({ status: 403, code: "HOST_CAPABILITY_DISABLED" });
    const o = (await c.get<HostOverview>("/host")).body;
    expect(o.capabilities.map((x) => x.id).sort()).toEqual([rwId, gitTermId].sort()); // the git terminal was never revoked
    const revoked = (await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = 'host_capability.revoked'")).rowCount ?? 0;
    expect(revoked).toBe(2);
  });
});

describe("the git refusal follows current grants", () => {
  it("once nobody can write the folder any more, git runs there again (it still asks first)", async () => {
    const grants = (await c.get<Array<{ id: string; resourceId: string | null }>>("/grants?active=true")).body.filter((g) => g.resourceId === rwId);
    expect(grants.length).toBeGreaterThan(0);
    for (const g of grants) expect((await c.delete(`/grants/${g.id}`)).status).toBe(204);
    const r = await gitReadOnly.call("g9", "host_terminal.exec", { resourceId: gitTermId, command: "/usr/bin/git", args: ["status"], cwd: work });
    expect(r.status).toBe("pending_approval");
  });
});
