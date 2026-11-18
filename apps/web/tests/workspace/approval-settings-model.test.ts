import type { ApprovalPolicy } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { effectiveApproval } from "../../src/features/workspace/side/approval-settings-model";

const RES = { id: "11111111-1111-4111-8111-111111111111", type: "browser" };
const policy = (p: Partial<ApprovalPolicy>): ApprovalPolicy => ({ id: crypto.randomUUID(), resourceType: null, resourceId: null, capabilityKey: "browser.download", requiresApproval: true, expiryS: null, isDefault: false, ...p });

describe("effectiveApproval", () => {
  it("falls back to the built-in default of the capability", () => {
    expect(effectiveApproval([], RES, "browser.download")).toEqual({ requiresApproval: true, expiryS: null, override: null });
    expect(effectiveApproval([], RES, "browser.read").requiresApproval).toBe(false);
  });
  it("a type-wide policy applies to the resource but is not an override of it", () => {
    const typeWide = policy({ resourceType: "browser", requiresApproval: false });
    const e = effectiveApproval([typeWide], RES, "browser.download");
    expect(e.requiresApproval).toBe(false);
    expect(e.override).toBeNull();
  });
  it("a resource-specific policy wins over the type-wide one", () => {
    const typeWide = policy({ resourceType: "browser", requiresApproval: false });
    const own = policy({ resourceId: RES.id, requiresApproval: true, expiryS: 300 });
    const e = effectiveApproval([typeWide, own], RES, "browser.download");
    expect(e).toEqual({ requiresApproval: true, expiryS: 300, override: own });
  });
  it("ignores policies of other resources and other capabilities", () => {
    const other = policy({ resourceId: "22222222-2222-4222-8222-222222222222", requiresApproval: false });
    const otherCap = policy({ resourceId: RES.id, capabilityKey: "browser.read", requiresApproval: true });
    expect(effectiveApproval([other, otherCap], RES, "browser.download").override).toBeNull();
  });
});
