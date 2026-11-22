// @vitest-environment jsdom
import type { ApprovalRequest } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mutate = vi.fn();
let current: ApprovalRequest;
vi.mock("../../src/features/approvals/api", () => ({
  useDecideApproval: () => ({ mutate, isPending: false, isError: false, error: null }),
  useApproval: () => ({ data: current, isPending: false, isError: false }),
}));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: unknown }) => <a href="#x">{children as never}</a> }));

import { InlineApproval } from "../../src/features/conversations/inline-approval";
import { projectChat } from "../../src/features/conversations/model/project";

afterEach(() => { cleanup(); mutate.mockReset(); });

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const approval = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id: U(1), executionId: U(2), agent: { id: U(3), name: "Research Agent" }, resource: { id: U(4), name: "Research Desktop", type: "desktop" },
  operation: "desktop.keyboard", capabilityKey: "desktop.input", paramsMasked: { text: "••••" }, requestedAt: "2026-01-01T10:00:00.000Z", expiresAt: null,
  status: "pending", decidedAt: null, decisionNote: null, outcome: null, conversation: { id: U(9), title: "My chat" }, ...over,
});

describe("inline approval card in the chat", () => {
  it("shows agent, resource, operation and masked parameters, and decides through the existing mutation", () => {
    current = approval();
    render(<ul><InlineApproval approvalRequestId={U(1)} status="pending" /></ul>);
    expect(screen.getByTestId("approval-agent").textContent).toBe("Research Agent");
    expect(screen.getByTestId("approval-resource").textContent).toBe("Research Desktop");
    expect(screen.getByTestId("approval-operation").textContent).toBe("desktop.keyboard");
    expect(screen.getByTestId("approval-params").textContent).toContain("••••");
    fireEvent.click(screen.getByRole("button", { name: /approve/i }));
    expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ id: U(1), decision: "approve" }));
    fireEvent.click(screen.getByRole("button", { name: /reject/i }));
    expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ id: U(1), decision: "reject" }));
    // the chat does not repeat a link to the very page it is on
    expect(screen.queryByText("open the conversation")).toBeNull();
    expect(screen.queryByText("open the task")).toBeNull();
  });

  it("resolves from the decision event received after a tray decision, before the refetch lands (no stale live buttons)", () => {
    current = approval({ status: "pending" }); // the cached request is still pending…
    render(<ul><InlineApproval approvalRequestId={U(1)} status="approved" /></ul>); // …but the chat's events already say approved
    const card = screen.getByTestId("approval-card");
    expect(card.getAttribute("data-status")).toBe("approved");
    expect(screen.queryByRole("button", { name: /^approve/i })).toBeNull();
  });

  it("an approval.decided event turns the chat entry from pending to decided", () => {
    const T = U(100);
    const ev = (seq: number, type: string, payload: Record<string, unknown>) => ({ id: U(seq + 500), executionId: T, seq, at: "2026-01-01T10:00:00.000Z", actor: "user", type, payload }) as never;
    const base = [ev(1, "tool.requested", { toolKey: "desktop.keyboard", paramsMasked: {} }), ev(2, "approval.requested", { approvalRequestId: U(1), operation: "desktop.keyboard", paramsMasked: {} })];
    const pending = projectChat({ turns: [{ id: T, number: 1, kind: "reply", state: "waiting_for_approval", events: base }], events: [] }).find((e) => e.kind === "approval");
    expect(pending).toMatchObject({ status: "pending" });
    const decided = projectChat({ turns: [{ id: T, number: 1, kind: "reply", state: "running", events: [...base, ev(3, "approval.decided", { approvalRequestId: U(1), decision: "rejected" })] }], events: [] }).find((e) => e.kind === "approval");
    expect(decided).toMatchObject({ status: "rejected" });
  });
});
