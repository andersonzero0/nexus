import { describe, expect, it } from "vitest";
import { effectiveExpiryS, resolveApprovalRequirement, type ApprovalPolicy } from "../../src/index.js";

const R1 = "00000000-0000-4000-8000-000000000001";
const R2 = "00000000-0000-4000-8000-000000000002";
const policy = (over: Partial<ApprovalPolicy> & Pick<ApprovalPolicy, "id" | "capabilityKey" | "requiresApproval">): ApprovalPolicy => ({ resourceType: null, resourceId: null, ...over });

describe("approval policy resolution (T179)", () => {
  it("falls back to the capability catalog default when no policy exists", () => {
    expect(resolveApprovalRequirement("fs.delete", R1, "filesystem", [])).toEqual({ requiresApproval: true, policyId: null, expiryS: null });
    expect(resolveApprovalRequirement("browser.navigate", R1, "browser", [])).toEqual({ requiresApproval: false, policyId: null, expiryS: null });
  });

  it("an unknown capability fails closed (requires approval)", () => {
    expect(resolveApprovalRequirement("nope.nothing", R1, "browser", []).requiresApproval).toBe(true);
  });

  it("a type-wide policy overrides the catalog default in both directions", () => {
    const off = policy({ id: "p-type-off", capabilityKey: "fs.delete", resourceType: "filesystem", requiresApproval: false });
    const on = policy({ id: "p-type-on", capabilityKey: "browser.navigate", resourceType: "browser", requiresApproval: true, expiryS: 300 });
    expect(resolveApprovalRequirement("fs.delete", R1, "filesystem", [off])).toEqual({ requiresApproval: false, policyId: "p-type-off", expiryS: null });
    expect(resolveApprovalRequirement("browser.navigate", R1, "browser", [on])).toEqual({ requiresApproval: true, policyId: "p-type-on", expiryS: 300 });
  });

  it("a resource-specific policy beats the type-wide one, only for that resource", () => {
    const typeWide = policy({ id: "t", capabilityKey: "browser.interact", resourceType: "browser", requiresApproval: true });
    const specific = policy({ id: "s", capabilityKey: "browser.interact", resourceId: R1, requiresApproval: false });
    expect(resolveApprovalRequirement("browser.interact", R1, "browser", [typeWide, specific]).policyId).toBe("s");
    expect(resolveApprovalRequirement("browser.interact", R1, "browser", [specific, typeWide]).requiresApproval).toBe(false);
    expect(resolveApprovalRequirement("browser.interact", R2, "browser", [typeWide, specific])).toMatchObject({ policyId: "t", requiresApproval: true });
  });

  it("ignores policies of another capability or another resource type", () => {
    const other = policy({ id: "o", capabilityKey: "browser.download", resourceType: "browser", requiresApproval: false });
    const wrongType = policy({ id: "w", capabilityKey: "fs.delete", resourceType: "terminal", requiresApproval: false });
    expect(resolveApprovalRequirement("fs.delete", R1, "filesystem", [other, wrongType]).policyId).toBeNull();
  });

  it("effective expiry: policy first, then the user default, else never", () => {
    expect(effectiveExpiryS(120, 900)).toBe(120);
    expect(effectiveExpiryS(null, 900)).toBe(900);
    expect(effectiveExpiryS(null, null)).toBeNull();
  });
});

describe("per-tool policies (integration tools, US9)", () => {
  const base = { resourceType: null, resourceId: null, capabilityKey: "mcp.invoke" } as const;
  it("a policy for one tool beats the resource and type-wide ones, and affects no other tool", () => {
    const policies = [
      { id: "type", ...base, resourceType: "mcp_server" as const, requiresApproval: false },
      { id: "res", ...base, resourceId: "R1", requiresApproval: false },
      { id: "tool", ...base, toolId: "T1", requiresApproval: true, expiryS: 60 },
    ];
    expect(resolveApprovalRequirement("mcp.invoke", "R1", "mcp_server", policies, "T1")).toEqual({ requiresApproval: true, policyId: "tool", expiryS: 60 });
    expect(resolveApprovalRequirement("mcp.invoke", "R1", "mcp_server", policies, "T2")).toMatchObject({ requiresApproval: false, policyId: "res" });
    expect(resolveApprovalRequirement("mcp.invoke", "R9", "mcp_server", policies, "T2")).toMatchObject({ requiresApproval: false, policyId: "type" });
  });

  it("a tool policy is never mistaken for a type-wide one, and the catalog default applies without any policy", () => {
    const toolOnly = [{ id: "tool", ...base, toolId: "T1", requiresApproval: true }];
    expect(resolveApprovalRequirement("mcp.invoke", "R1", "mcp_server", toolOnly, "T2")).toEqual({ requiresApproval: false, policyId: null, expiryS: null });
    expect(resolveApprovalRequirement("mcp.invoke", null, null, [], null)).toEqual({ requiresApproval: false, policyId: null, expiryS: null });
  });
});
