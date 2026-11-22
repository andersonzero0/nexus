import { describe, expect, it } from "vitest";
import { OPERANDS_ONLY_SAFE_PROGRAMS, PROJECT_CONFIG_PROGRAMS, authorize, writableOverlap, type AuthorizeInput, type AuthorizeResource } from "../../src/permissions/authorize.js";

const RID = "00000000-0000-4000-8000-0000000000bb";
const term = (over: Partial<AuthorizeResource> = {}): AuthorizeResource => ({
  id: RID,
  type: "host_terminal",
  status: "available",
  capabilities: ["host_terminal.exec"],
  scope: { commands: [{ path: "/usr/bin/ls" }, { path: "/usr/bin/git", argsPattern: "status|log" }], cwds: ["/home/me/project"] },
  ...over,
});
const call = (input: Record<string, unknown>, over: Partial<AuthorizeInput> = {}): ReturnType<typeof authorize> =>
  authorize({
    tool: { key: "host_terminal.exec", kind: "resource", enabled: true, capabilityKey: "host_terminal.exec", resourceType: "host_terminal" },
    assigned: true,
    resource: term(),
    resourceInScope: true,
    grant: { id: "g", capabilities: ["host_terminal.exec"], restrictions: {}, revoked: false },
    userControl: false,
    policies: [],
    input,
    ...over,
  });
const code = (r: ReturnType<typeof authorize>): string => (r.kind === "deny" ? r.code : `not-deny:${r.kind}`);

describe("authorize — host terminal resource scope", () => {
  it("a command and directory the user enabled need approval by default (host_terminal.exec is high sensitivity)", () => {
    expect(call({ command: "/usr/bin/ls", args: ["docs"], cwd: "/home/me/project" }).kind).toBe("require_approval");
    // no argument pattern: options are refused, they are how most programs are told to run other code
    expect(code(call({ command: "/usr/bin/ls", args: ["-la"], cwd: "/home/me/project" }))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(call({ command: "/usr/bin/ls", args: [], cwd: "/home/me/project/src/deep" }).kind).toBe("require_approval");
    expect(call({ command: "/usr/bin/git", args: ["status"], cwd: "/home/me/project" }).kind).toBe("require_approval");
  });

  it("denies a command that was never enabled, before any approval is requested", () => {
    expect(code(call({ command: "/usr/bin/rm", args: ["-rf", "/"], cwd: "/home/me/project" }))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(code(call({ command: "rm", args: [], cwd: "/home/me/project" }))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(code(call({ command: "/usr/bin/git", args: ["push"], cwd: "/home/me/project" }))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(code(call({ command: "/usr/bin/git", args: ["status; rm -rf /"], cwd: "/home/me/project" }))).toBe("HOST_COMMAND_NOT_ALLOWED");
    expect(code(call({ command: "/usr/bin/../bin/ls", args: [], cwd: "/home/me/project" }))).toBe("HOST_COMMAND_NOT_ALLOWED");
  });

  it("denies a working directory outside the enabled ones (lexically; the bridge also resolves links)", () => {
    for (const cwd of ["/", "/home/me", "/home/me/project-evil", "/home/me/project/../secrets", "project", ".", "", 7, undefined]) {
      expect(code(call({ command: "/usr/bin/ls", args: [], cwd })), String(cwd)).toBe("HOST_CWD_NOT_ALLOWED");
    }
  });

  it("a grant can only narrow the scope, never widen it", () => {
    const narrow = { id: "g", capabilities: ["host_terminal.exec"], restrictions: { commands: [{ path: "/usr/bin/ls" }] }, revoked: false };
    expect(code(call({ command: "/usr/bin/git", args: ["status"], cwd: "/home/me/project" }, { grant: narrow }))).toBe("RESTRICTION_VIOLATION");
    const wide = { id: "g", capabilities: ["host_terminal.exec"], restrictions: { commands: [{ path: "/usr/bin/rm" }] }, revoked: false };
    expect(code(call({ command: "/usr/bin/rm", args: [], cwd: "/home/me/project" }, { grant: wide }))).toBe("HOST_COMMAND_NOT_ALLOWED");
  });

  it("a resource without a scope (a stored scope that failed to validate) is handled by the caller as an empty scope: nothing runs", () => {
    const empty = term({ scope: { commands: [], cwds: [] } });
    expect(code(call({ command: "/usr/bin/ls", args: [], cwd: "/home/me/project" }, { resource: empty }))).toBe("HOST_COMMAND_NOT_ALLOWED");
  });

  it("the scope does not apply to other resource types", () => {
    const r = authorize({
      tool: { key: "terminal.exec", kind: "resource", enabled: true, capabilityKey: "terminal.exec", resourceType: "terminal" },
      assigned: true,
      resource: { id: RID, type: "terminal", status: "available", capabilities: ["terminal.exec"], scope: { commands: [], cwds: [] } },
      resourceInScope: true,
      grant: { id: "g", capabilities: ["terminal.exec"], restrictions: {}, revoked: false },
      userControl: false,
      policies: [],
      input: { command: "anything" },
    });
    expect(r.kind).toBe("allow");
  });
});

describe("writableOverlap (programs that read project config)", () => {
  it("finds a writable root that contains the directory, or lies inside it", () => {
    expect(writableOverlap("/home/me/project", ["/home/me/project"])).toBe("/home/me/project");
    expect(writableOverlap("/home/me/project/src", ["/home/me/project"])).toBe("/home/me/project");
    expect(writableOverlap("/home/me", ["/home/me/project"])).toBe("/home/me/project");
  });
  it("ignores unrelated roots, including a sibling that only shares a prefix", () => {
    expect(writableOverlap("/home/me/project", ["/home/me/project-evil", "/srv/data"])).toBeUndefined();
    expect(writableOverlap("/home/me/project", [])).toBeUndefined();
  });
  it("covers git and the package managers", () => {
    for (const p of ["git", "npm", "pnpm", "cargo"]) expect(PROJECT_CONFIG_PROGRAMS.has(p)).toBe(true);
    expect(PROJECT_CONFIG_PROGRAMS.has("ls")).toBe(false);
  });
  it("only print-only programs are exempt from the writable-directory rule (deny by default)", () => {
    for (const p of ["ls", "cat", "echo", "sleep"]) expect(OPERANDS_ONLY_SAFE_PROGRAMS.has(p)).toBe(true);
    for (const p of ["git", "python3", "node", "bash", "make", "unknown-tool"]) expect(OPERANDS_ONLY_SAFE_PROGRAMS.has(p)).toBe(false);
  });
});
