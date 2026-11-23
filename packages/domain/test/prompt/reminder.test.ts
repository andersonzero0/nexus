import { describe, expect, it } from "vitest";
import { classifyOutcome, DENIAL_CODES, isNameRejection, PERMISSION_DENIAL_CODES, reminderText } from "../../src/prompt/index.js";

describe("reminder (contracts/prompt-layers.md §9)", () => {
  it("texts are byte-exact", () => {
    expect(reminderText("failure", "TOOL_ERROR")).toBe("Platform note: your last action failed (TOOL_ERROR). Try another way, or tell the owner that the work is not done.");
    expect(reminderText("denial", "APPROVAL_REJECTED")).toBe("Platform note: the owner denied that action (APPROVAL_REJECTED). Do not try it again. Tell the owner what was not done.");
  });

  it("every denied code is a denial except the two name slips; every failed is a failure; a success needs none", () => {
    for (const code of ["APPROVAL_REJECTED", "APPROVAL_EXPIRED", "NOT_AUTHORIZED", "GRANT_REVOKED", "CAPABILITY_UNKNOWN", "RESTRICTION_VIOLATION", "HOST_COMMAND_NOT_ALLOWED", "RESOURCE_NOT_IN_SCOPE", "TOOL_NOT_ASSIGNED", "TOOL_DISABLED", "HANDOFF_NO_TOOLS"]) {
      expect(classifyOutcome("denied", code), code).toBe("denial");
      expect(DENIAL_CODES.has(code), code).toBe(true);
    }
    expect(classifyOutcome("denied", "TOOL_UNKNOWN")).toBe("failure");
    expect(classifyOutcome("denied", "TOOL_NOT_OFFERED")).toBe("failure");
    expect(classifyOutcome("failed", "RESOURCE_UNKNOWN")).toBe("failure");
    expect(classifyOutcome("failed", null)).toBe("failure");
    expect(classifyOutcome("succeeded", null)).toBeNull();
  });

  it("the quality signals: permission denials and name rejections", () => {
    expect([...PERMISSION_DENIAL_CODES].sort()).toEqual(["APPROVAL_EXPIRED", "APPROVAL_REJECTED", "CAPABILITY_UNKNOWN", "GRANT_REVOKED", "HOST_COMMAND_NOT_ALLOWED", "NOT_AUTHORIZED", "RESTRICTION_VIOLATION"]);
    expect(isNameRejection("denied", "TOOL_UNKNOWN")).toBe(true);
    expect(isNameRejection("denied", "TOOL_NOT_OFFERED")).toBe(true);
    expect(isNameRejection("failed", "RESOURCE_UNKNOWN")).toBe(true);
    expect(isNameRejection("failed", "RESOURCE_AMBIGUOUS")).toBe(true);
    expect(isNameRejection("failed", "MEMORY_ITEM_UNKNOWN")).toBe(true);
    expect(isNameRejection("failed", "TOOL_ERROR")).toBe(false);
    expect(isNameRejection("denied", "NOT_AUTHORIZED")).toBe(false);
  });
});
