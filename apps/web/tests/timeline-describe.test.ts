import type { ExecutionEvent } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { describeEvent } from "../src/features/executions/timeline";

const ev = (type: string, payload: Record<string, unknown>): ExecutionEvent =>
  ({ id: "00000000-0000-4000-8000-000000000001", executionId: "00000000-0000-4000-8000-000000000002", seq: 1, at: "2026-01-01T00:00:00.000Z", actor: "user", type, payload }) as unknown as ExecutionEvent;

describe("handover entries", () => {
  it("renders take-control and hand-back in the timeline", () => {
    expect(describeEvent(ev("resource.control_taken", { resourceId: "x" }))?.title).toBe("You took control");
    expect(describeEvent(ev("resource.control_returned", { resourceId: "x" }))).toMatchObject({ title: "Control handed back to the agent", tone: "success" });
  });
  it("explains held tool calls by reason", () => {
    expect(describeEvent(ev("tool.held", { reason: "user_control" }))?.detail).toContain("hand control back");
    expect(describeEvent(ev("tool.held", { reason: "resource_unavailable" }))?.detail).toContain("unavailable");
  });
});

describe("resource loss (US5)", () => {
  it("tells the user a resource went away, why, and that the task keeps going", () => {
    const d = describeEvent(ev("resource.unavailable", { resourceId: "00000000-0000-4000-8000-000000000008", reason: "The environment was stopped" }));
    expect(d).toMatchObject({ title: "Resource became unavailable", tone: "danger" });
    expect(d?.detail).toContain("The environment was stopped");
    expect(d?.detail).toContain("keeps going");
  });
});

describe("access entries (US3)", () => {
  it("renders a denial with a plain headline per code and the server's reason as detail", () => {
    expect(describeEvent(ev("tool.denied", { reason: "the agent has no access to Desk", code: "NOT_AUTHORIZED" }))).toMatchObject({ kind: "denied", tone: "danger", title: "Denied: no permission for this", detail: "the agent has no access to Desk" });
    expect(describeEvent(ev("tool.denied", { reason: "revoked", code: "GRANT_REVOKED" }))?.title).toBe("Denied: access was revoked");
    expect(describeEvent(ev("tool.denied", { reason: "host evil.test is not in this grant's allowed hosts", code: "RESTRICTION_VIOLATION" }))?.title).toContain("limit on the grant");
    expect(describeEvent(ev("tool.denied", { reason: "x", code: "SOMETHING_NEW" }))?.title).toBe("Denied");
  });
  it("renders a revocation distinctly from a denial and from a failure", () => {
    const r = describeEvent(ev("grant.revoked", { grantId: "00000000-0000-4000-8000-000000000009", resourceId: "00000000-0000-4000-8000-000000000008" }));
    expect(r).toMatchObject({ kind: "revoked", tone: "warning", title: "Access revoked" });
    expect(r?.detail).toContain("next action");
    expect(describeEvent(ev("grant.revoked", { grantId: "00000000-0000-4000-8000-000000000009", toolKey: "mcp.x" }))?.detail).toContain("mcp.x");
    expect(describeEvent(ev("tool.failed", { error: { message: "boom" }, durationMs: 1 }))?.kind).toBeUndefined();
  });
});

describe("platform reminder (spec 004, FR-048)", () => {
  it("is a warning-toned note in the run timeline", () => {
    expect(describeEvent(ev("platform.reminder", { kind: "failure", code: "TOOL_ERROR", text: "Platform note: x" }))).toMatchObject({ title: "Platform note: try another way", tone: "warning" });
    const denial = describeEvent(ev("platform.reminder", { kind: "denial", code: "APPROVAL_REJECTED", text: "Platform note: y" }));
    expect(denial?.title).toBe("Platform note: do not try that again");
    expect(denial?.detail).toContain("APPROVAL_REJECTED");
  });
});

describe("image pipeline", () => {
  it("shows the owner a capture that could not be stored, with the reason", () => {
    const d = describeEvent(ev("capture.failed", { error: "CDP session is gone" }));
    expect(d).toMatchObject({ title: "Capture failed", tone: "warning" });
    expect(d?.detail).toContain("CDP session is gone");
  });
});
