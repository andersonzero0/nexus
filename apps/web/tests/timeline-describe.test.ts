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
