import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_BRIDGE_API_BASE, type BridgeCapability } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadBridgeConfig } from "../../src/config.js";
import { startHostBridge, type RunningBridge } from "../../src/runtime.js";

/** The real bridge over its real Unix socket, driven the way the control plane (or an attacker who has the token) would. */
let bridge: RunningBridge;
let data: string;
let outer: string;
let share: string;
let rwId: string;
let roId: string;
let termId: string;
const SECRET = "OUTSIDE-SECRET";

interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown> & { error?: { code: string; message: string } };
}
const call = (method: string, path: string, body?: unknown, token: string | null = bridge.token): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      { socketPath: bridge.socketPath, path: `${HOST_BRIDGE_API_BASE}${path}`, method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, body: (text ? JSON.parse(text) : {}) as Reply["body"] });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
const code = (r: Reply): string | undefined => (r.body.error as { code: string } | undefined)?.code;
const uuid = (n: number): string => `0190a000-0000-7000-8000-${String(n).padStart(12, "0")}`;

beforeAll(async () => {
  outer = realpathSync(mkdtempSync(join(tmpdir(), "nexus-bridge-")));
  data = join(outer, "data");
  share = join(outer, "share");
  mkdirSync(join(share, "docs"), { recursive: true });
  writeFileSync(join(share, "docs", "readme.md"), "hello host");
  writeFileSync(join(outer, "secret.txt"), SECRET);
  symlinkSync(join(outer, "secret.txt"), join(share, "docs", "link.txt"));
  symlinkSync(outer, join(share, "escape"));
  mkdirSync(join(outer, "elsewhere"));
  bridge = await startHostBridge(loadBridgeConfig({ NEXUS_DATA: data }));
  rwId = uuid(1);
  roId = uuid(2);
  termId = uuid(3);
});
afterAll(async () => {
  await (bridge as RunningBridge | undefined)?.close();
  rmSync(outer, { recursive: true, force: true });
});

const push = (caps: BridgeCapability[]): Promise<Reply> => call("PUT", "/capabilities", { capabilities: caps });
const folderCaps = (): BridgeCapability[] => [
  { type: "host_filesystem", resourceId: rwId, config: { root: share, mode: "rw" } },
  { type: "host_filesystem", resourceId: roId, config: { root: share, mode: "ro" } },
];
const termCap = (over: Partial<Extract<BridgeCapability, { type: "host_terminal" }>["config"]> = {}): BridgeCapability => ({
  type: "host_terminal",
  resourceId: termId,
  config: { allowedCommands: [{ path: "/bin/echo" }, { path: "/bin/sleep", argsPattern: "[0-9]+" }, { path: "/bin/pwd" }], allowedCwds: [share], timeoutS: 5, ...over },
});

describe("transport and default state", () => {
  it("listens on a 0600 Unix socket and refuses callers without the bearer token", async () => {
    expect((await call("GET", "/health", undefined, null)).status).toBe(401);
    expect((await call("GET", "/health", undefined, "wrong-token")).status).toBe(401);
    expect((await call("PUT", "/capabilities", { capabilities: [] }, null)).status).toBe(401);
  });

  it("exposes nothing before the control plane pushes capabilities (FR-031)", async () => {
    const h = await call("GET", "/health");
    expect(h.body).toMatchObject({ ready: true, capabilities: [] });
    for (const [path, body] of [
      [`/fs/${rwId}/list`, { path: "." }],
      [`/fs/${rwId}/read`, { path: "docs/readme.md" }],
      [`/fs/${rwId}/write`, { path: "x.txt", content: "x" }],
      [`/fs/${rwId}/delete`, { path: "docs/readme.md" }],
      [`/terminal/${termId}/exec`, { command: "/bin/echo", args: ["hi"], cwd: share }],
    ] as const) {
      const r = await call("POST", path, body);
      expect(code(r), path).toBe("HOST_CAPABILITY_DISABLED");
    }
    expect(existsSync(join(share, "x.txt"))).toBe(false);
  });

  it("validates the capability push", async () => {
    expect((await call("PUT", "/capabilities", { capabilities: [{ type: "host_filesystem", resourceId: "nope", config: { root: "relative", mode: "rw" } }] })).status).toBe(400);
    expect((await call("PUT", "/capabilities", { capabilities: [], extra: 1 })).status).toBe(400);
    expect((await call("GET", "/nothing")).status).toBe(404);
  });
});

describe("folder operations", () => {
  beforeAll(async () => {
    expect((await push(folderCaps())).status).toBe(200);
  });

  it("lists, reads, writes (creating parents) and deletes inside a read-write folder", async () => {
    const list = await call("POST", `/fs/${rwId}/list`, { path: "docs" });
    expect(list.status).toBe(200);
    expect((list.body["entries"] as Array<{ name: string; kind: string }>).map((e) => `${e.kind}:${e.name}`)).toEqual(["symlink:link.txt", "file:readme.md"]);
    const read = await call("POST", `/fs/${rwId}/read`, { path: "docs/readme.md" });
    expect(read.body).toMatchObject({ content: "hello host", encoding: "utf8", truncated: false });
    const w = await call("POST", `/fs/${rwId}/write`, { path: "notes/2026/todo.txt", content: "ship US8" });
    expect(w.body).toMatchObject({ bytesWritten: 8 });
    expect(readFileSync(join(share, "notes", "2026", "todo.txt"), "utf8")).toBe("ship US8");
    expect((await call("POST", `/fs/${rwId}/write`, { path: "notes/2026/todo.txt", content: "again", mode: "create" })).body.error?.code).toBe("HOST_ALREADY_EXISTS");
    expect((await call("POST", `/fs/${rwId}/delete`, { path: "notes/2026/todo.txt" })).status).toBe(204);
    expect(existsSync(join(share, "notes", "2026", "todo.txt"))).toBe(false);
  });

  it("a read-only folder reads but refuses write and delete", async () => {
    expect((await call("POST", `/fs/${roId}/read`, { path: "docs/readme.md" })).body).toMatchObject({ content: "hello host" });
    const w = await call("POST", `/fs/${roId}/write`, { path: "docs/readme.md", content: "pwned" });
    expect(code(w)).toBe("HOST_READ_ONLY");
    expect(code(await call("POST", `/fs/${roId}/delete`, { path: "docs/readme.md" }))).toBe("HOST_READ_ONLY");
    expect(readFileSync(join(share, "docs", "readme.md"), "utf8")).toBe("hello host");
  });

  it("re-validates scope itself: traversal, absolute paths and links never leave the folder", async () => {
    const attempts: Array<[string, string, Record<string, unknown>, string]> = [
      ["read", "traversal", { path: "../secret.txt" }, "HOST_PATH_OUTSIDE_ROOT"],
      ["read", "absolute", { path: "/etc/passwd" }, "HOST_PATH_OUTSIDE_ROOT"],
      ["read", "NUL byte", { path: "docs/a\u0000b" }, "HOST_PATH_OUTSIDE_ROOT"],
      ["read", "symlink to a file outside", { path: "docs/link.txt" }, "HOST_SYMLINK_ESCAPE"],
      ["read", "through a symlinked directory", { path: "escape/secret.txt" }, "HOST_SYMLINK_ESCAPE"],
      ["list", "symlinked directory", { path: "escape" }, "HOST_SYMLINK_ESCAPE"],
      ["write", "write through a symlinked directory", { path: "escape/elsewhere/pwned.txt", content: "pwned" }, "HOST_SYMLINK_ESCAPE"],
      ["write", "traversal write", { path: "../pwned.txt", content: "pwned" }, "HOST_PATH_OUTSIDE_ROOT"],
      ["write", "write onto a link", { path: "docs/link.txt", content: "pwned" }, "HOST_SYMLINK_ESCAPE"],
      ["delete", "delete through a symlinked directory", { path: "escape/secret.txt" }, "HOST_SYMLINK_ESCAPE"],
      ["delete", "traversal delete", { path: "../secret.txt" }, "HOST_PATH_OUTSIDE_ROOT"],
    ];
    for (const [op, why, body, expected] of attempts) {
      const r = await call("POST", `/fs/${rwId}/${op}`, body);
      expect(code(r), why).toBe(expected);
      expect(r.status, why).toBe(403);
      expect(JSON.stringify(r.body), why).not.toContain(SECRET);
    }
    expect(readFileSync(join(outer, "secret.txt"), "utf8")).toBe(SECRET);
    expect(existsSync(join(outer, "pwned.txt"))).toBe(false);
    expect(existsSync(join(outer, "elsewhere", "pwned.txt"))).toBe(false);
  });

  it("refuses a folder whose root was swapped for a symlink after it was enabled", async () => {
    const swapped = join(outer, "swapped");
    mkdirSync(swapped);
    const swappedId = uuid(9);
    expect((await push([...folderCaps(), { type: "host_filesystem", resourceId: swappedId, config: { root: swapped, mode: "rw" } }])).status).toBe(200);
    expect((await call("POST", `/fs/${swappedId}/list`, { path: "." })).status).toBe(200);
    rmSync(swapped, { recursive: true });
    symlinkSync(join(outer, "elsewhere"), swapped);
    expect(code(await call("POST", `/fs/${swappedId}/list`, { path: "." }))).toBe("HOST_SYMLINK_ESCAPE");
    await push(folderCaps());
  });

  it("answers a terminal id on a filesystem route (and the reverse) as a disabled capability", async () => {
    await push([...folderCaps(), termCap()]);
    expect(code(await call("POST", `/fs/${termId}/list`, { path: "." }))).toBe("HOST_CAPABILITY_DISABLED");
    expect(code(await call("POST", `/terminal/${rwId}/exec`, { command: "/bin/echo", args: [], cwd: share }))).toBe("HOST_CAPABILITY_DISABLED");
    await push(folderCaps());
  });
});

describe("terminal", () => {
  beforeAll(async () => {
    await push([...folderCaps(), termCap()]);
  });
  const exec = (command: string, args: string[], cwd = share, timeoutS?: number): Promise<Reply> => call("POST", `/terminal/${termId}/exec`, { command, args, cwd, ...(timeoutS ? { timeoutS } : {}) });

  it("runs an allowed command without a shell, in an allowed directory", async () => {
    const r = await exec("/bin/echo", ["hello", "$HOME;", "&&", "id"]);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ exitCode: 0, stdout: "hello $HOME; && id\n", truncated: false });
    expect((await exec("/bin/pwd", [], join(share, "docs"))).body["stdout"]).toBe(`${join(share, "docs")}\n`);
  });

  it("rejects commands that are not on the list, or whose arguments do not match", async () => {
    expect(code(await exec("/bin/rm", ["-rf", share]))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(code(await exec("rm", ["x"]))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(code(await exec("/bin/sleep", ["1; rm -rf /"]))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(code(await exec("/bin/echo ", ["x"]))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(code(await exec("/bin/../bin/echo", ["x"]))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(existsSync(share)).toBe(true);
  });

  it("rejects working directories outside the enabled ones", async () => {
    for (const cwd of [outer, join(outer, "elsewhere"), "docs", ".", join(share, "escape"), "/"]) {
      expect(code(await exec("/bin/pwd", [], cwd)), cwd).toBe("HOST_CWD_NOT_ALLOWED");
    }
  });

  it("kills a command that exceeds the timeout (HOST_TIMEOUT) and reports a missing executable", async () => {
    const t0 = Date.now();
    const r = await exec("/bin/sleep", ["30"], share, 1);
    expect(code(r)).toBe("HOST_TIMEOUT");
    expect(Date.now() - t0).toBeLessThan(5000);
    await push([...folderCaps(), termCap({ allowedCommands: [{ path: "/nonexistent/tool" }] })]);
    expect(code(await exec("/nonexistent/tool", []))).toBe("HOST_COMMAND_FAILED_TO_START");
    await push([...folderCaps(), termCap()]);
  });

  it("scrubs the environment: nothing of the bridge's own variables reaches the command", async () => {
    await push([...folderCaps(), termCap({ allowedCommands: [{ path: "/usr/bin/env" }] })]);
    const r = await exec("/usr/bin/env", []);
    expect(r.status).toBe(200);
    const text = String(r.body["stdout"]);
    expect(text).not.toContain("NEXUS_DATA");
    expect(text).toContain("PATH=");
    // HOME is an empty private directory (not the working directory), and git is told to ignore user/system/repo-run settings
    const home = /^HOME=(.*)$/m.exec(text)?.[1] ?? "";
    expect(home).toContain("nexus-term-");
    expect(home).not.toBe(share);
    expect(text).toContain("GIT_CONFIG_GLOBAL=/dev/null");
    expect(text).toContain("GIT_CONFIG_NOSYSTEM=1");
    expect(text).toContain("GIT_CONFIG_KEY_0=core.fsmonitor");
    expect(text).toContain("GIT_ALLOW_PROTOCOL=none");
    expect(text).toContain("GIT_ASKPASS=/bin/false");
    await push([...folderCaps(), termCap()]);
  });

  it("revoking the terminal kills a running command at once (HOST_CAPABILITY_DISABLED) and later calls fail", async () => {
    const running = exec("/bin/sleep", ["20"], share, 30);
    await new Promise((r) => setTimeout(r, 300));
    const t0 = Date.now();
    await push(folderCaps());
    const r = await running;
    expect(code(r)).toBe("HOST_CAPABILITY_DISABLED");
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(code(await exec("/bin/echo", ["x"]))).toBe("HOST_CAPABILITY_DISABLED");
  });
});

describe("revocation", () => {
  it("removing a folder from the set disables it immediately; an emptied set exposes nothing again", async () => {
    await push(folderCaps());
    expect((await call("POST", `/fs/${rwId}/read`, { path: "docs/readme.md" })).status).toBe(200);
    await push([]);
    expect(code(await call("POST", `/fs/${rwId}/read`, { path: "docs/readme.md" }))).toBe("HOST_CAPABILITY_DISABLED");
    expect((await call("GET", "/health")).body).toMatchObject({ capabilities: [] });
  });
});
