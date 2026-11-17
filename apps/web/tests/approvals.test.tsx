// @vitest-environment jsdom
import type { ApprovalRequest, ExecutionDetail, ExecutionEvent } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mutate = vi.fn();
vi.mock("../src/features/approvals/api", () => ({
  useDecideApproval: () => ({ mutate, isPending: false, isError: false, error: null }),
}));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: unknown }) => <a href="#x">{children as never}</a> }));

import { ApprovalCard } from "../src/features/approvals/approval-card";
import { describePolicy, describeRemaining, formatParams, isUrgent, remainingMs, sortPending } from "../src/features/approvals/approval-model";
import { applyEventToDetail } from "../src/features/executions/live-cache";
import { describeEvent } from "../src/features/executions/timeline";
import { pauseControl } from "../src/features/monitor/controls";

afterEach(() => { cleanup(); mutate.mockReset(); });

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const approval = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: U(1), executionId: U(2), agent: { id: U(3), name: "Research Agent" }, resource: { id: U(4), name: "Research Desktop", type: "desktop" },
  operation: "desktop.keyboard", capabilityKey: "desktop.input", paramsMasked: { text: "••••" }, requestedAt: "2026-01-01T10:00:00.000Z", expiresAt: null,
  status: "pending", decidedAt: null, decisionNote: null, outcome: null, ...over,
});
const ev = (seq: number, type: string, payload: Record<string, unknown>): ExecutionEvent =>
  ({ id: U(9), executionId: U(2), seq, at: "2026-01-01T00:00:00.000Z", actor: "user", type, payload }) as unknown as ExecutionEvent;

describe("approval model", () => {
  it("counts down to the expiry, and says an unanswered request counts as rejected", () => {
    const now = Date.parse("2026-01-01T10:00:00Z");
    expect(describeRemaining(remainingMs(null, now))).toBe("Does not expire");
    expect(describeRemaining(remainingMs("2026-01-01T10:00:42Z", now))).toBe("Expires in 42 s");
    expect(describeRemaining(remainingMs("2026-01-01T10:04:12Z", now))).toBe("Expires in 4 min 12 s");
    expect(describeRemaining(remainingMs("2026-01-01T12:30:00Z", now))).toBe("Expires in 2 h 30 min");
    expect(describeRemaining(remainingMs("2026-01-01T09:59:59Z", now))).toMatch(/Expired.*rejected/);
    expect(isUrgent(30_000)).toBe(true);
    expect(isUrgent(120_000)).toBe(false);
    expect(isUrgent(null)).toBe(false);
    expect(isUrgent(-5)).toBe(false);
  });

  it("shows parameters as pretty JSON and caps huge ones", () => {
    expect(formatParams({ text: "••••" })).toBe('{\n  "text": "••••"\n}');
    expect(formatParams(null)).toBe("No parameters");
    const big = formatParams({ blob: "x".repeat(10_000) });
    expect(big.length).toBeLessThan(4200);
    expect(big).toContain("more characters");
  });

  it("lists the oldest request first", () => {
    const list = sortPending([approval({ id: U(5), requestedAt: "2026-01-01T10:05:00Z" }), approval({ id: U(6), requestedAt: "2026-01-01T10:01:00Z" })]);
    expect(list.map((a) => a.id)).toEqual([U(6), U(5)]);
  });

  it("describes a policy in one line, noting built-in defaults and expiry", () => {
    expect(describePolicy({ capabilityKey: "fs.delete", requiresApproval: true, expiryS: null, isDefault: true })).toBe("Ask me first (built-in default)");
    expect(describePolicy({ capabilityKey: "fs.delete", requiresApproval: true, expiryS: 300, isDefault: true })).toContain("lapses after 5 min");
    expect(describePolicy({ capabilityKey: "desktop.input", requiresApproval: true, expiryS: null, isDefault: false })).toBe("Ask me first");
    expect(describePolicy({ capabilityKey: "fs.delete", requiresApproval: false, expiryS: null, isDefault: true })).toBe("Run without asking");
  });
});

describe("approval card (US4-AS1, FR-040..042)", () => {
  it("shows who asks, what, where, and the masked parameters, with approve and reject", () => {
    render(<ul><ApprovalCard approval={approval()} /></ul>);
    expect(screen.getByTestId("approval-agent").textContent).toBe("Research Agent");
    expect(screen.getByTestId("approval-operation").textContent).toBe("desktop.keyboard");
    expect(screen.getByTestId("approval-resource").textContent).toBe("Research Desktop");
    expect(screen.getByTestId("approval-params").textContent).toContain("••••");
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
  });

  it("sends the decision with the optional note and nothing else", () => {
    render(<ul><ApprovalCard approval={approval()} /></ul>);
    fireEvent.change(screen.getByLabelText(/Note/), { target: { value: " looks fine " } });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(mutate).toHaveBeenCalledWith({ id: U(1), decision: "approve", note: "looks fine" });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(mutate).toHaveBeenLastCalledWith({ id: U(1), decision: "reject", note: "looks fine" });
  });

  it("omits an empty note", () => {
    render(<ul><ApprovalCard approval={approval()} /></ul>);
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(mutate).toHaveBeenCalledWith({ id: U(1), decision: "reject" });
  });

  it("a decided request has no decision buttons and states what happened to the action", () => {
    render(<ul><ApprovalCard approval={approval({ status: "approved", decidedAt: "2026-01-01T10:01:00Z", outcome: "executed_succeeded", decisionNote: "ok" })} /></ul>);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    const result = within(screen.getByTestId("approval-card")).getByTestId("approval-result").textContent;
    expect(result).toContain("Approved");
    expect(result).toContain("Ran and succeeded");
    expect(result).toContain("“ok”");
  });

  it("an expired or rejected request says the action did not run", () => {
    render(<ul><ApprovalCard approval={approval({ status: "expired", decidedAt: "2026-01-01T10:05:00Z", outcome: "not_executed" })} /></ul>);
    expect(screen.getByTestId("approval-result").textContent).toContain("Did not run");
  });

  it("flags a request that is about to lapse", () => {
    const soon = new Date(Date.now() + 20_000).toISOString();
    render(<ul><ApprovalCard approval={approval({ expiresAt: soon })} /></ul>);
    expect(screen.getByTestId("approval-expiry").getAttribute("data-urgent")).toBe("true");
  });
});

describe("pause/resume control (FR-017, FR-049)", () => {
  const d = (over: Partial<Pick<ExecutionDetail, "state" | "pauseSupported" | "pauseUnsupportedReason" | "pauseRequestedAt">>): Pick<ExecutionDetail, "state" | "pauseSupported" | "pauseUnsupportedReason" | "pauseRequestedAt"> =>
    ({ state: "running", pauseSupported: true, pauseUnsupportedReason: null, pauseRequestedAt: null, ...over });

  it("a running execution can be paused", () => {
    expect(pauseControl(d({}))).toMatchObject({ action: "pause", disabled: false, explanation: null });
  });
  it("shows that a pause is on its way and lets the user withdraw it", () => {
    expect(pauseControl(d({ pauseRequestedAt: "2026-01-01T00:00:00Z" }))).toMatchObject({ action: "resume", disabled: false, pausing: true });
  });
  it("a paused execution offers resume", () => {
    expect(pauseControl(d({ state: "paused" }))).toMatchObject({ action: "resume", disabled: false });
  });
  it("is disabled WITH an explanation when the mechanism cannot suspend", () => {
    const c = pauseControl(d({ pauseSupported: false, pauseUnsupportedReason: "no durable suspension" }));
    expect(c).toMatchObject({ action: "pause", disabled: true, explanation: "no durable suspension" });
  });
  it("is disabled with an explanation while waiting for approval or before it runs", () => {
    expect(pauseControl(d({ state: "waiting_for_approval" }))).toMatchObject({ disabled: true, explanation: expect.stringContaining("approval") as string });
    expect(pauseControl(d({ state: "queued" }))).toMatchObject({ disabled: true, explanation: expect.stringContaining("running") as string });
  });
  it("offers nothing once the execution has ended", () => {
    for (const state of ["completed", "failed", "cancelled", "interrupted"] as const) expect(pauseControl(d({ state }))).toMatchObject({ action: "none" });
  });
});

describe("timeline and live detail", () => {
  it("renders the request and each kind of decision, all distinct from tool failures", () => {
    expect(describeEvent(ev(1, "approval.requested", { approvalRequestId: U(1), operation: "desktop.mouse", paramsMasked: {} }))).toMatchObject({ title: "Waiting for your approval: desktop.mouse", tone: "warning" });
    expect(describeEvent(ev(2, "approval.decided", { approvalRequestId: U(1), decision: "approved" }))).toMatchObject({ title: "You approved the action", tone: "success" });
    expect(describeEvent(ev(3, "approval.decided", { approvalRequestId: U(1), decision: "rejected", note: "no" }))).toMatchObject({ title: "You rejected the action", tone: "danger", detail: expect.stringContaining("Note: no") as string });
    expect(describeEvent(ev(4, "approval.decided", { approvalRequestId: U(1), decision: "expired" }))?.detail).toContain("counts as a rejection");
    expect(describeEvent(ev(5, "approval.decided", { approvalRequestId: U(1), decision: "cancelled" }))?.tone).toBe("neutral");
    expect(describeEvent(ev(6, "tool.denied", { reason: "rejected by user", code: "APPROVAL_REJECTED" }))?.title).toBe("Denied: you rejected this action");
  });

  it("keeps pendingApprovals and the pause request in step with the events", () => {
    let detail = { state: "running", activity: "thinking", stateReason: null, startedAt: null, endedAt: null, stepCount: 0, lastSeq: 0, result: null, error: null, pendingApprovals: [], pauseRequestedAt: null } as unknown as ExecutionDetail;
    detail = applyEventToDetail(detail, ev(1, "approval.requested", { approvalRequestId: U(1), operation: "x", paramsMasked: {} }));
    detail = applyEventToDetail(detail, ev(2, "approval.requested", { approvalRequestId: U(5), operation: "y", paramsMasked: {} }));
    expect(detail.pendingApprovals).toEqual([U(1), U(5)]);
    detail = applyEventToDetail(detail, ev(3, "approval.decided", { approvalRequestId: U(1), decision: "approved" }));
    expect(detail.pendingApprovals).toEqual([U(5)]);
    detail = applyEventToDetail(detail, ev(4, "warning", { code: "PAUSE_REQUESTED", message: "x" }));
    expect(detail.pauseRequestedAt).not.toBeNull();
    detail = applyEventToDetail(detail, ev(5, "execution.state_changed", { from: "running", to: "paused", activity: "idle" }));
    expect(detail).toMatchObject({ state: "paused", pauseRequestedAt: null });
  });
});
