import { describe, expect, it } from "vitest";
import { approvalsAvailable } from "../src/features/permissions/grant-model";

describe("approvals are available (US4)", () => {
  it("a capability that asks for approval is no longer refused at call time", () => {
    expect(approvalsAvailable()).toBe(true);
  });
});
