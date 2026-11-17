import { describe, expect, it } from "vitest";
import { resolveApprovalRequirement, type ApprovalPolicy } from "../../src/approvals/policy-resolution.js";
import { authorize, type AuthorizeInput, type AuthorizeResource, type AuthorizeTool } from "../../src/permissions/authorize.js";

const RID = "00000000-0000-4000-8000-0000000000aa";

const tool = (over: Partial<AuthorizeTool> = {}): AuthorizeTool => ({ key: "browser.navigate", kind: "resource", enabled: true, capabilityKey: "browser.navigate", resourceType: "browser", ...over });
const resource = (over: Partial<AuthorizeResource> = {}): AuthorizeResource => ({
  id: RID,
  type: "browser",
  status: "available",
  capabilities: ["browser.navigate", "browser.read", "browser.interact", "browser.download"],
  ...over,
});
const base = (over: Partial<AuthorizeInput> = {}): AuthorizeInput => ({
  tool: tool(),
  assigned: true,
  resource: resource(),
  resourceInScope: true,
  grant: { id: "g1", capabilities: ["browser.navigate", "browser.read"], restrictions: {}, revoked: false },
  userControl: false,
  policies: [],
  input: { url: "https://example.com/" },
  ...over,
});
const policy = (over: Partial<ApprovalPolicy>): ApprovalPolicy => ({ id: "p1", resourceType: null, resourceId: null, capabilityKey: "browser.navigate", requiresApproval: true, ...over });

const deny = (r: ReturnType<typeof authorize>): string => (r.kind === "deny" ? r.code : `not-deny:${r.kind}`);

describe("authorize — default deny", () => {
  it("allows a granted capability and reports the grant", () => {
    expect(authorize(base())).toEqual({ kind: "allow", grantId: "g1" });
  });

  it("denies a resource tool when there is no grant", () => {
    const r = authorize(base({ grant: null }));
    expect(r).toMatchObject({ kind: "deny", code: "NOT_AUTHORIZED" });
  });

  it("denies a tool that is not assigned or is disabled, even with a grant", () => {
    expect(deny(authorize(base({ assigned: false })))).toBe("NOT_AUTHORIZED");
    expect(deny(authorize(base({ tool: tool({ enabled: false }) })))).toBe("NOT_AUTHORIZED");
  });

  it("allows an assigned, enabled global tool without any grant and denies it when unassigned", () => {
    const global = tool({ key: "clock.now", kind: "global", capabilityKey: null, resourceType: null });
    expect(authorize(base({ tool: global, resource: null, grant: null, input: {} }))).toEqual({ kind: "allow" });
    expect(deny(authorize(base({ tool: global, assigned: false, resource: null, grant: null })))).toBe("NOT_AUTHORIZED");
  });

  it("denies a resource-bound call whose resource did not resolve", () => {
    expect(deny(authorize(base({ resource: null })))).toBe("RESOURCE_NOT_IN_SCOPE");
  });

  it("denies a resource outside the execution's resourceScope", () => {
    expect(deny(authorize(base({ resourceInScope: false })))).toBe("RESOURCE_NOT_IN_SCOPE");
  });

  it("denies when the resource type does not match the tool", () => {
    expect(deny(authorize(base({ resource: resource({ type: "desktop" }) })))).toBe("NOT_AUTHORIZED");
  });
});

describe("authorize — capabilities", () => {
  it("distinguishes read from write: a read-only grant cannot write", () => {
    const readOnly = { id: "g", capabilities: ["desktop.view"], restrictions: {}, revoked: false };
    const desk = resource({ type: "desktop", capabilities: ["desktop.view", "desktop.input"] });
    const view = tool({ key: "desktop.screenshot", capabilityKey: "desktop.view", resourceType: "desktop" });
    const input = tool({ key: "desktop.mouse", capabilityKey: "desktop.input", resourceType: "desktop" });
    expect(authorize(base({ tool: view, resource: desk, grant: readOnly, input: {} })).kind).toBe("allow");
    const r = authorize(base({ tool: input, resource: desk, grant: readOnly, input: {} }));
    expect(r).toMatchObject({ kind: "deny", code: "NOT_AUTHORIZED" });
    expect((r as { reason: string }).reason).toContain("desktop.input");
  });

  it("denies a capability that is not in the catalog (unknown / forged)", () => {
    const t = tool({ key: "browser.teleport", capabilityKey: "browser.teleport" });
    const g = { id: "g", capabilities: ["browser.teleport"], restrictions: {}, revoked: false };
    expect(deny(authorize(base({ tool: t, grant: g, resource: resource({ capabilities: ["browser.teleport"] }) })))).toBe("CAPABILITY_UNKNOWN");
  });

  it("denies a resource tool that maps to no capability", () => {
    expect(deny(authorize(base({ tool: tool({ capabilityKey: null }) })))).toBe("CAPABILITY_UNKNOWN");
  });

  it("denies a capability the resource itself does not expose, even if the grant lists it", () => {
    const g = { id: "g", capabilities: ["browser.download"], restrictions: {}, revoked: false };
    const t = tool({ key: "browser.download", capabilityKey: "browser.download" });
    const r = resource({ capabilities: ["browser.navigate"] });
    expect(deny(authorize(base({ tool: t, grant: g, resource: r, input: {} })))).toBe("NOT_AUTHORIZED");
  });

  it("denies with GRANT_REVOKED when the only grant is revoked", () => {
    const r = authorize(base({ grant: { id: "g", capabilities: ["browser.navigate"], restrictions: {}, revoked: true } }));
    expect(r).toMatchObject({ kind: "deny", code: "GRANT_REVOKED" });
  });
});

describe("authorize — hold", () => {
  it("holds while the user controls the resource", () => {
    expect(authorize(base({ userControl: true }))).toEqual({ kind: "hold", reason: "user_control" });
  });

  it("holds while the resource is unavailable", () => {
    for (const status of ["unavailable", "disconnected", "unauthorized"] as const) {
      expect(authorize(base({ resource: resource({ status }) }))).toEqual({ kind: "hold", reason: "resource_unavailable" });
    }
  });

  it("denial wins over hold: no grant is never turned into a hold", () => {
    expect(deny(authorize(base({ grant: null, userControl: true })))).toBe("NOT_AUTHORIZED");
    expect(deny(authorize(base({ grant: null, resource: resource({ status: "unavailable" }) })))).toBe("NOT_AUTHORIZED");
  });

  it("a restriction violation is denied, not held", () => {
    const g = { id: "g", capabilities: ["browser.navigate"], restrictions: { urlAllow: ["allowed.example"] }, revoked: false };
    expect(deny(authorize(base({ grant: g, userControl: true, input: { url: "https://other.example/" } })))).toBe("RESTRICTION_VIOLATION");
  });
});

describe("authorize — URL restrictions (browser.navigate)", () => {
  const withR = (restrictions: Record<string, unknown>, url: string) =>
    authorize(base({ grant: { id: "g", capabilities: ["browser.navigate"], restrictions, revoked: false }, input: { url } }));

  it("enforces urlAllow", () => {
    expect(withR({ urlAllow: ["*.example.com"] }, "https://docs.example.com/x").kind).toBe("allow");
    expect(deny(withR({ urlAllow: ["*.example.com"] }, "https://evil.test/"))).toBe("RESTRICTION_VIOLATION");
    expect(deny(withR({ urlAllow: ["*.example.com"] }, "https://example.com/"))).toBe("RESTRICTION_VIOLATION");
  });

  it("urlDeny wins over urlAllow", () => {
    expect(deny(withR({ urlAllow: ["*"], urlDeny: ["bad.example.com"] }, "https://bad.example.com/"))).toBe("RESTRICTION_VIOLATION");
  });

  it("denies internal targets unless the grant opts in", () => {
    expect(deny(withR({}, "http://localhost:3000/"))).toBe("RESTRICTION_VIOLATION");
    expect(deny(withR({}, "http://169.254.169.254/latest/meta-data"))).toBe("RESTRICTION_VIOLATION");
    expect(withR({ allowInternal: true }, "http://localhost:3000/").kind).toBe("allow");
  });

  it("denies non-http schemes and a missing or non-string url", () => {
    expect(deny(withR({}, "file:///etc/passwd"))).toBe("RESTRICTION_VIOLATION");
    expect(deny(authorize(base({ input: {} })))).toBe("RESTRICTION_VIOLATION");
    expect(deny(authorize(base({ input: { url: 42 } })))).toBe("RESTRICTION_VIOLATION");
  });
});

describe("authorize — path restrictions (fs / host_fs)", () => {
  const fsTool = tool({ key: "fs.read", capabilityKey: "fs.read", resourceType: "filesystem" });
  const fsRes = resource({ type: "filesystem", capabilities: ["fs.read", "fs.write", "fs.delete"] });
  const at = (paths: string[] | undefined, path: unknown) =>
    authorize(base({ tool: fsTool, resource: fsRes, grant: { id: "g", capabilities: ["fs.read"], restrictions: paths ? { paths } : {}, revoked: false }, input: { path } }));

  it("allows paths inside an allowed sub-path and denies the rest", () => {
    expect(at(["docs"], "docs/a/b.txt").kind).toBe("allow");
    expect(at(["docs"], "./docs/a.txt").kind).toBe("allow");
    expect(at(["docs/"], "docs").kind).toBe("allow");
    expect(deny(at(["docs"], "src/a.txt"))).toBe("RESTRICTION_VIOLATION");
  });

  it("does not treat a look-alike sibling as inside (docs-evil vs docs)", () => {
    expect(deny(at(["docs"], "docs-evil/a.txt"))).toBe("RESTRICTION_VIOLATION");
  });

  it("rejects traversal, absolute paths, backslashes and NUL bytes", () => {
    for (const p of ["docs/../secrets", "../docs/a", "/etc/passwd", "docs\\..\\x", "docs/a\0.txt", "C:/docs/a", ""]) expect(deny(at(["docs"], p))).toBe("RESTRICTION_VIOLATION");
  });

  it("no `paths` restriction means no narrowing here (root confinement is the adapter's job)", () => {
    expect(at(undefined, "anything/at/all").kind).toBe("allow");
  });

  it("an explicitly empty `paths` list allows nothing (fail closed)", () => {
    expect(deny(at([], "docs/a"))).toBe("RESTRICTION_VIOLATION");
  });

  it("requires a string path when paths are restricted", () => {
    expect(deny(at(["docs"], undefined))).toBe("RESTRICTION_VIOLATION");
    expect(deny(at(["docs"], 7))).toBe("RESTRICTION_VIOLATION");
  });
});

describe("authorize — command restrictions (terminal.exec)", () => {
  const exec = tool({ key: "terminal.exec", capabilityKey: "terminal.exec", resourceType: "terminal" });
  const term = resource({ type: "terminal", capabilities: ["terminal.exec"] });
  const run = (commands: Array<{ path: string; argsPattern?: string }> | undefined, input: Record<string, unknown>) =>
    authorize(base({ tool: exec, resource: term, grant: { id: "g", capabilities: ["terminal.exec"], restrictions: commands ? { commands } : {}, revoked: false }, input }));

  it("allows only listed commands", () => {
    expect(run([{ path: "/usr/bin/git" }], { command: "/usr/bin/git", args: ["status"] }).kind).toBe("allow");
    expect(deny(run([{ path: "/usr/bin/git" }], { command: "/usr/bin/rm", args: ["-rf", "/"] }))).toBe("RESTRICTION_VIOLATION");
    expect(deny(run([{ path: "/usr/bin/git" }], { command: "/usr/bin/git/../rm" }))).toBe("RESTRICTION_VIOLATION");
  });

  it("anchors argsPattern to the whole argument string", () => {
    const c = [{ path: "git", argsPattern: "status|log( -n \\d+)?" }];
    expect(run(c, { command: "git", args: ["status"] }).kind).toBe("allow");
    expect(run(c, { command: "git", args: ["log", "-n", "5"] }).kind).toBe("allow");
    expect(deny(run(c, { command: "git", args: ["status; rm -rf /"] }))).toBe("RESTRICTION_VIOLATION");
    expect(deny(run(c, { command: "git", args: ["push"] }))).toBe("RESTRICTION_VIOLATION");
  });

  it("an invalid argsPattern matches nothing (fail closed) and an empty list allows nothing", () => {
    expect(deny(run([{ path: "git", argsPattern: "(" }], { command: "git", args: [] }))).toBe("RESTRICTION_VIOLATION");
    expect(deny(run([], { command: "git" }))).toBe("RESTRICTION_VIOLATION");
  });

  it("no `commands` restriction means no narrowing", () => {
    expect(run(undefined, { command: "anything" }).kind).toBe("allow");
  });
});

describe("authorize — approval policies", () => {
  const dl = tool({ key: "browser.download", capabilityKey: "browser.download" });
  const dlGrant = { id: "g", capabilities: ["browser.download"], restrictions: {}, revoked: false };
  const dlBase = (policies: ApprovalPolicy[] = []) => base({ tool: dl, grant: dlGrant, policies, input: {} });

  it("falls back to the capability-catalog default (browser.download requires approval)", () => {
    expect(authorize(dlBase())).toEqual({ kind: "require_approval", policyId: null, capabilityKey: "browser.download", expiryS: null, grantId: "g" });
  });

  it("a low-sensitivity capability needs no approval by default", () => {
    expect(authorize(base()).kind).toBe("allow");
  });

  it("a type-wide policy can require approval for a capability that does not by default", () => {
    const r = authorize(base({ policies: [policy({ resourceType: "browser" })] }));
    expect(r).toEqual({ kind: "require_approval", policyId: "p1", capabilityKey: "browser.navigate", expiryS: null, grantId: "g1" });
  });

  it("a resource-specific policy overrides the type-wide one in both directions", () => {
    expect(authorize(base({ policies: [policy({ id: "t", resourceType: "browser", requiresApproval: true }), policy({ id: "r", resourceId: RID, requiresApproval: false })] })).kind).toBe("allow");
    const r = authorize(dlBase([policy({ id: "t", resourceType: "browser", capabilityKey: "browser.download", requiresApproval: false }), policy({ id: "r", resourceId: RID, capabilityKey: "browser.download", requiresApproval: true })]));
    expect(r).toMatchObject({ kind: "require_approval", policyId: "r" });
  });

  it("ignores policies for other resources, types or capabilities", () => {
    const others = [policy({ resourceId: "00000000-0000-4000-8000-0000000000bb" }), policy({ resourceType: "desktop" }), policy({ resourceType: "browser", capabilityKey: "browser.read" })];
    expect(authorize(base({ policies: others })).kind).toBe("allow");
  });

  it("a hold takes precedence over requiring approval, and a deny over both", () => {
    expect(authorize({ ...dlBase(), userControl: true })).toEqual({ kind: "hold", reason: "user_control" });
    expect(deny(authorize({ ...dlBase(), grant: null }))).toBe("NOT_AUTHORIZED");
  });

  it("resolveApprovalRequirement follows resource → type → catalog", () => {
    expect(resolveApprovalRequirement("browser.download", RID, "browser", [])).toEqual({ requiresApproval: true, policyId: null, expiryS: null });
    expect(resolveApprovalRequirement("browser.read", RID, "browser", [])).toEqual({ requiresApproval: false, policyId: null, expiryS: null });
    expect(resolveApprovalRequirement("browser.read", RID, "browser", [policy({ capabilityKey: "browser.read", resourceType: "browser" })])).toEqual({ requiresApproval: true, policyId: "p1", expiryS: null });
  });
});

describe("authorize — MCP tools", () => {
  const mcp = tool({ key: "mcp.github.search", kind: "mcp", capabilityKey: null, resourceType: null });
  const integration = resource({ type: "mcp_server", capabilities: ["mcp.invoke"] });
  const input = (over: Partial<AuthorizeInput>): AuthorizeInput => base({ tool: mcp, resource: integration, input: {}, grant: { id: "gt", capabilities: ["mcp.invoke"], restrictions: {}, revoked: false }, ...over });

  it("needs a tool grant covering mcp.invoke", () => {
    expect(authorize(input({}))).toEqual({ kind: "allow", grantId: "gt" });
    expect(deny(authorize(input({ grant: null })))).toBe("NOT_AUTHORIZED");
    expect(deny(authorize(input({ grant: { id: "gt", capabilities: ["browser.read"], restrictions: {}, revoked: false } })))).toBe("NOT_AUTHORIZED");
    expect(deny(authorize(input({ grant: { id: "gt", capabilities: ["mcp.invoke"], restrictions: {}, revoked: true } })))).toBe("GRANT_REVOKED");
  });

  it("holds while the integration is unavailable", () => {
    expect(authorize(input({ resource: resource({ type: "mcp_server", status: "disconnected", capabilities: ["mcp.invoke"] }) }))).toEqual({ kind: "hold", reason: "resource_unavailable" });
  });
});

describe("authorize — purity", () => {
  it("does not mutate its input and is deterministic", () => {
    const i = base();
    const frozen = JSON.stringify(i);
    const a = authorize(i);
    const b = authorize(i);
    expect(a).toEqual(b);
    expect(JSON.stringify(i)).toBe(frozen);
  });
});
