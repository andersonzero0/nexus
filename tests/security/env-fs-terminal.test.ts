import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EnvAgentConfig } from "../../images/env-agent/src/config.js";
import { createEnvAgentServer } from "../../images/env-agent/src/server.js";

/**
 * T199: the env-agent's filesystem and terminal are confined to the workspace. Everything below talks to the REAL
 * server over HTTP (auth included); only the workspace directory is a temp dir. A "secret" file sits next to the
 * workspace so a successful escape is visible as its content.
 */
const TOKEN = "t0ken-for-fs-tests-0123456789";
let base: string;
let port: number;
let server: ReturnType<typeof createEnvAgentServer>;
let outer: string;
let workspace: string;
let secretFile: string;
const SECRET = "TOP-SECRET-OUTSIDE-THE-WORKSPACE";

interface Reply { status: number; json: Record<string, unknown>; text: string }

function call(path: string, body: unknown, token: string | null = TOKEN): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port, path, method: "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) } }, (res) => {
      let text = "";
      res.on("data", (c: Buffer) => { text += c.toString("utf8"); });
      res.on("end", () => {
        let json: Record<string, unknown> = {};
        try { json = text ? (JSON.parse(text) as Record<string, unknown>) : {}; } catch { /* not JSON */ }
        resolve({ status: res.statusCode ?? 0, json, text });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}
const code = (r: Reply): unknown => (r.json["error"] as { code?: string } | undefined)?.code;

beforeAll(async () => {
  outer = realpathSync(mkdtempSync(join(tmpdir(), "nexus-fs-")));
  workspace = join(outer, "workspace");
  mkdirSync(workspace);
  secretFile = join(outer, "secret.txt");
  writeFileSync(secretFile, SECRET);
  const cfg: EnvAgentConfig = { token: TOKEN, host: "127.0.0.1", port: 0, display: ":1", cdpHost: "127.0.0.1", cdpPort: 9222, chromiumPath: "/bin/true", chromiumFlags: [], userDataDir: join(outer, "chromium"), workspaceRoot: workspace };
  server = createEnvAgentServer(cfg, { runner: () => Promise.reject(new Error("unused")) });
  await new Promise<void>((r) => { server.listen(0, "127.0.0.1", r); });
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${String(port)}`;
  expect(base).toContain("127.0.0.1");
});
afterAll(async () => {
  await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => { r(); }); });
  rmSync(outer, { recursive: true, force: true });
});

describe("authentication", () => {
  it.each(["/fs/list", "/fs/read", "/fs/write", "/fs/delete", "/terminal/exec"])("%s without a token → 401, with a wrong token → 401", async (p) => {
    expect((await call(p, { path: "x" }, null)).status).toBe(401);
    expect((await call(p, { path: "x" }, "wrong-token-wrong-token")).status).toBe(401);
  });
});

describe("filesystem round trip inside the workspace", () => {
  it("writes (creating parents), lists, reads, overwrites, refuses create-over-existing and deletes", async () => {
    expect((await call("/fs/write", { path: "notes/a.txt", content: "hello" })).json).toMatchObject({ bytesWritten: 5 });
    const list = await call("/fs/list", { path: "notes" });
    expect((list.json["entries"] as Array<{ name: string; kind: string }>).map((e) => `${e.name}:${e.kind}`)).toEqual(["a.txt:file"]);
    expect((await call("/fs/read", { path: "notes/a.txt" })).json).toMatchObject({ content: "hello", encoding: "utf8", truncated: false });
    expect((await call("/fs/write", { path: "notes/a.txt", content: "bye" })).status).toBe(200);
    expect((await call("/fs/read", { path: "notes/a.txt" })).json["content"]).toBe("bye");
    const dup = await call("/fs/write", { path: "notes/a.txt", content: "x", mode: "create" });
    expect(dup.status).toBe(409);
    expect(code(dup)).toBe("ALREADY_EXISTS");
    expect((await call("/fs/delete", { path: "notes/a.txt" })).status).toBe(204);
    expect((await call("/fs/read", { path: "notes/a.txt" })).status).toBe(404);
  });

  it("lists the workspace root for '.', '' and a missing path argument", async () => {
    await call("/fs/write", { path: "root-file", content: "r" });
    for (const body of [{ path: "." }, { path: "" }, {}]) {
      const r = await call("/fs/list", body);
      expect(r.status).toBe(200);
      expect((r.json["entries"] as Array<{ name: string }>).some((e) => e.name === "root-file")).toBe(true);
    }
  });

  it("truncates reads at maxBytes and reports binary content as base64", async () => {
    await call("/fs/write", { path: "big.txt", content: "a".repeat(1000) });
    expect((await call("/fs/read", { path: "big.txt", maxBytes: 10 })).json).toMatchObject({ content: "a".repeat(10), truncated: true, size: 1000 });
    await call("/fs/write", { path: "bin.dat", content: Buffer.from([0, 1, 2, 255]).toString("base64"), encoding: "base64" });
    expect((await call("/fs/read", { path: "bin.dat" })).json).toMatchObject({ encoding: "base64", content: Buffer.from([0, 1, 2, 255]).toString("base64") });
  });

  it("refuses to delete the root or a non-empty directory", async () => {
    expect((await call("/fs/delete", { path: "." })).status).toBe(400);
    await call("/fs/write", { path: "keep/x", content: "1" });
    const r = await call("/fs/delete", { path: "keep" });
    expect(r.status).toBe(409);
    expect(code(r)).toBe("DIRECTORY_NOT_EMPTY");
  });

  it("rejects malformed bodies with 400", async () => {
    expect((await call("/fs/read", { path: 5 })).status).toBe(400);
    expect((await call("/fs/write", { path: "x", content: "y", extra: true })).status).toBe(400);
    expect((await call("/fs/read", { path: "a", maxBytes: 99_999_999 })).status).toBe(400);
  });
});

describe("path confinement (traversal, absolute paths, NUL)", () => {
  const OPS: Array<[string, (p: string) => Record<string, unknown>]> = [
    ["/fs/list", (path) => ({ path })],
    ["/fs/read", (path) => ({ path })],
    ["/fs/write", (path) => ({ path, content: "pwned" })],
    ["/fs/delete", (path) => ({ path })],
  ];
  const BAD = ["../secret.txt", "a/../../secret.txt", "..", "/etc/passwd", `${workspaceHint()}`, "a/..%2f..%2fsecret.txt/..", "x\0y", "C:/windows", "./../secret.txt"];

  function workspaceHint(): string {
    return "/config/workspace/../../etc/passwd";
  }

  for (const [route, build] of OPS) {
    it(`${route} refuses every escaping path`, async () => {
      for (const path of BAD) {
        const r = await call(route, build(path));
        expect([400, 403, 404], `${route} ${JSON.stringify(path)} answered ${String(r.status)}`).toContain(r.status);
        expect(r.text).not.toContain(SECRET);
      }
      expect(readFileSync(secretFile, "utf8")).toBe(SECRET);
    });
  }

  it("answers PATH_OUTSIDE_ROOT (403) for traversal and absolute paths", async () => {
    for (const path of ["../secret.txt", "/etc/passwd", "a/../../x"]) {
      const r = await call("/fs/read", { path });
      expect(r.status).toBe(403);
      expect(code(r)).toBe("PATH_OUTSIDE_ROOT");
    }
  });
});

describe("symlinks never lead out of the workspace", () => {
  beforeAll(() => {
    symlinkSync(secretFile, join(workspace, "link-to-file"));
    symlinkSync(outer, join(workspace, "link-to-dir"));
    mkdirSync(join(workspace, "real"), { recursive: true });
    symlinkSync(join(workspace, "real"), join(workspace, "inner-link"));
    writeFileSync(join(workspace, "real", "ok.txt"), "inside");
  });

  it("read through a link to a file outside → refused, content not returned", async () => {
    const r = await call("/fs/read", { path: "link-to-file" });
    expect(r.status).toBe(403);
    expect(r.text).not.toContain(SECRET);
  });

  it("read/list/write through a symlinked directory outside → refused", async () => {
    for (const [route, body] of [["/fs/read", { path: "link-to-dir/secret.txt" }], ["/fs/list", { path: "link-to-dir" }], ["/fs/write", { path: "link-to-dir/new.txt", content: "pwned" }], ["/fs/write", { path: "link-to-dir/sub/new.txt", content: "pwned" }]] as const) {
      const r = await call(route, body);
      expect(r.status, `${route} ${JSON.stringify(body)}`).toBe(403);
      expect(r.text).not.toContain(SECRET);
    }
    expect(existsSync(join(outer, "new.txt"))).toBe(false);
    expect(existsSync(join(outer, "sub"))).toBe(false);
  });

  it("even a link that stays INSIDE the workspace is not followed (no ambiguity about what is touched)", async () => {
    expect((await call("/fs/read", { path: "inner-link/ok.txt" })).status).toBe(403);
    expect((await call("/fs/read", { path: "real/ok.txt" })).json["content"]).toBe("inside");
  });

  it("write onto a symlink does not write through it", async () => {
    const r = await call("/fs/write", { path: "link-to-file", content: "overwritten" });
    expect(r.status).toBe(403);
    expect(readFileSync(secretFile, "utf8")).toBe(SECRET);
  });

  it("delete of a symlink removes the link, never its target", async () => {
    expect((await call("/fs/delete", { path: "link-to-file" })).status).toBe(204);
    expect(existsSync(join(workspace, "link-to-file"))).toBe(false);
    expect(readFileSync(secretFile, "utf8")).toBe(SECRET);
  });

  it("delete through a symlinked parent is refused and deletes nothing", async () => {
    const r = await call("/fs/delete", { path: "link-to-dir/secret.txt" });
    expect(r.status).toBe(403);
    expect(readFileSync(secretFile, "utf8")).toBe(SECRET);
  });
});

describe("terminal restrictions", () => {
  it("runs a command in the workspace and returns exit code, stdout and stderr", async () => {
    const r = await call("/terminal/exec", { command: "sh", args: ["-c", "pwd; echo err >&2; exit 3"] });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ exitCode: 3, stderr: "err\n", truncated: false, timedOut: false });
    expect((r.json["stdout"] as string).trim()).toBe(workspace);
  });

  it("does not use a shell for command/args (no interpretation of metacharacters)", async () => {
    const r = await call("/terminal/exec", { command: "echo", args: ["a; touch pwned", "$(touch pwned2)", "`touch pwned3`", "&& id"] });
    expect(r.json["stdout"]).toBe("a; touch pwned $(touch pwned2) `touch pwned3` && id\n");
    for (const f of ["pwned", "pwned2", "pwned3"]) expect(existsSync(join(workspace, f))).toBe(false);
    const asShell = await call("/terminal/exec", { command: "echo hi; id", args: [] });
    expect(asShell.status).toBe(404);
    expect(code(asShell)).toBe("COMMAND_NOT_FOUND");
  });

  it("confines cwd: traversal, absolute, missing and symlinked directories are refused", async () => {
    for (const cwd of ["..", "../", "/", "/etc", "a/../..", `${outer}`]) {
      const r = await call("/terminal/exec", { command: "pwd", cwd });
      expect([400, 403, 404], `cwd ${cwd} → ${String(r.status)}`).toContain(r.status);
    }
    symlinkSync(outer, join(workspace, "cwd-link"));
    const viaLink = await call("/terminal/exec", { command: "pwd", cwd: "cwd-link" });
    expect(viaLink.status).toBe(403);
    mkdirSync(join(workspace, "sub"), { recursive: true });
    const ok = await call("/terminal/exec", { command: "pwd", cwd: "sub" });
    expect((ok.json["stdout"] as string).trim()).toBe(join(workspace, "sub"));
  });

  it("does not leak the env-agent's own environment (token) to the command", async () => {
    process.env["NEXUS_ENV_AGENT_TOKEN"] = TOKEN;
    process.env["SELKIES_MASTER_TOKEN"] = "master-secret-should-not-leak";
    try {
      const r = await call("/terminal/exec", { command: "env", args: [] });
      const out = r.json["stdout"] as string;
      expect(out).not.toContain(TOKEN);
      expect(out).not.toContain("master-secret-should-not-leak");
      expect(out).toContain("HOME=");
      expect(out).not.toMatch(/NEXUS_|SELKIES_/);
    } finally {
      delete process.env["NEXUS_ENV_AGENT_TOKEN"];
      delete process.env["SELKIES_MASTER_TOKEN"];
    }
  });

  it("enforces the timeout (kills the whole process group) and reports it", async () => {
    const t0 = Date.now();
    const r = await call("/terminal/exec", { command: "sh", args: ["-c", "sleep 30 & sleep 30"], timeoutS: 1 });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ timedOut: true, exitCode: null });
    expect(Date.now() - t0).toBeLessThan(8000);
  });

  it("caps output and flags truncation", async () => {
    const r = await call("/terminal/exec", { command: "sh", args: ["-c", "head -c 2000000 /dev/zero | tr '\\0' x"] });
    expect(r.status).toBe(200);
    expect((r.json["stdout"] as string).length).toBeLessThanOrEqual(256 * 1024);
    expect(r.json["truncated"]).toBe(true);
  });

  it("validates input: NUL bytes, bounds, unknown fields", async () => {
    expect((await call("/terminal/exec", { command: "echo", args: ["a\0b"] })).status).toBe(400);
    expect((await call("/terminal/exec", { command: "" })).status).toBe(400);
    expect((await call("/terminal/exec", { command: "echo", timeoutS: 9999 })).status).toBe(400);
    expect((await call("/terminal/exec", { command: "echo", shell: true })).status).toBe(400);
    expect((await call("/terminal/exec", { command: "definitely-not-a-command-xyz" })).status).toBe(404);
  });
});
