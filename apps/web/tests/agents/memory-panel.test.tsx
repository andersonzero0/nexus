// @vitest-environment jsdom
import type { MemoryItem, MemorySummary } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const item = (n: number, over: Partial<MemoryItem> = {}): MemoryItem => ({
  id: U(n), ref: `m${String(n)}`, content: `note ${String(n)}`, type: "fact", status: "active", pendingReason: null, origin: { kind: "execution", executionId: U(900), conversationId: null }, sourceExecutionId: U(900),
  createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", lastChangedBy: "agent", useCount: 3, lastUsedAt: "2026-11-20T00:00:00.000Z", lastConfirmedAt: "2026-11-01T00:00:00.000Z", stale: { unused: false, unconfirmed: false }, ...over,
});

const state = { all: [] as MemoryItem[], pending: [] as MemoryItem[], summary: { count: 0, ceiling: 200, pending: 0, ceilingReachedAt: null, memoryMode: "persistent" } as MemorySummary };
const calls: Array<[string, unknown]> = [];
const mutation = (name: string) => ({ mutate: (arg: unknown, opts?: { onSettled?: () => void; onSuccess?: () => void }) => { calls.push([name, arg]); opts?.onSuccess?.(); opts?.onSettled?.(); }, isPending: false, isError: false, error: null });
const queries: unknown[] = [];
vi.mock("../../src/features/agents/memory/api", () => ({
  useAgentMemory: (_id: string, q: { status?: string } = {}) => { queries.push(q); const data = q.status === "pending" ? state.pending : state.all; return { data, isPending: false, isError: false, error: null, refetch: vi.fn() }; },
  useMemorySummary: () => ({ data: state.summary, isPending: false }),
  useCreateMemory: () => mutation("create"), usePatchMemory: () => mutation("patch"), useApproveMemory: () => mutation("approve"), useRejectMemory: () => mutation("reject"),
  useDeleteMemoryItem: () => mutation("delete"), useBulkDeleteMemory: () => mutation("bulk"), useClearMemory: () => mutation("clear"),
}));
const settingsSave = mutation("settings");
vi.mock("../../src/features/prompt/api", () => ({
  useAgentPromptSettings: () => ({ data: { memory: { lessonReview: false, ceiling: 200 } } }),
  useSavePromptSettings: () => settingsSave,
}));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a> }));

import { MemoryPanel } from "../../src/features/agents/memory/memory-panel";

afterEach(() => { cleanup(); calls.length = 0; state.all = []; state.pending = []; state.summary = { count: 0, ceiling: 200, pending: 0, ceilingReachedAt: null, memoryMode: "persistent" }; });

describe("memory panel (FR-042–FR-045)", () => {
  it("shows each note with ref, type, origin link, status, uses, last used and who changed it last", () => {
    state.all = [item(1, { type: "lesson", content: "When X fails, do Y", lastChangedBy: "owner", origin: { kind: "conversation", executionId: U(900), conversationId: U(901) } }), item(2, { origin: { kind: "owner", executionId: null, conversationId: null } })];
    state.summary = { ...state.summary, count: 2 };
    render(<MemoryPanel agentId="a" />);
    const rows = screen.getAllByTestId("memory-item");
    expect(rows).toHaveLength(2);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByText("When X fails, do Y")).toBeTruthy();
    expect(first.getByText("m1")).toBeTruthy();
    expect(first.getByRole("link", { name: "A conversation" })).toBeTruthy();
    expect(rows[0]?.textContent).toMatch(/Lesson.*active.*used 3×.*last changed by owner/);
    expect(within(rows[1] as HTMLElement).getByText("You")).toBeTruthy();
    expect(screen.getByText(/2 of 200 notes/)).toBeTruthy();
  });

  it("the type, status and age filters change the query", () => {
    render(<MemoryPanel agentId="a" />);
    const group = within(screen.getByRole("group", { name: "Filters" }));
    fireEvent.change(group.getByLabelText("Type"), { target: { value: "lesson" } });
    expect(queries).toContainEqual({ type: "lesson" });
    fireEvent.change(group.getByLabelText("Age"), { target: { value: "unused" } });
    expect(queries).toContainEqual({ type: "lesson", stale: "unused" });
    fireEvent.change(group.getByLabelText("Status"), { target: { value: "pending" } });
    expect(queries).toContainEqual({ type: "lesson", stale: "unused", status: "pending" });
  });

  it("the review list offers approve, edit and approve, and reject for pending notes, with the reason", () => {
    state.pending = [item(5, { type: "lesson", status: "pending", pendingReason: "lesson_review", content: "When X fails, do Y" }), item(6, { status: "pending", pendingReason: "verbatim_output", content: "copied text" })];
    render(<MemoryPanel agentId="a" />);
    const review = within(screen.getByTestId("review-list"));
    expect(review.getByText(/Waiting for your review \(2\)/)).toBeTruthy();
    const rows = review.getAllByTestId("review-item");
    expect(rows[0]?.textContent).toMatch(/waits for your review/);
    expect(rows[1]?.textContent).toMatch(/copied from a tool's output/);
    fireEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Approve" }));
    expect(calls).toContainEqual(["approve", { id: U(5) }]);
    fireEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Edit and approve" }));
    fireEvent.change(screen.getByLabelText("Text of m5"), { target: { value: "When X fails, do Z" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and approve" }));
    expect(calls).toContainEqual(["approve", { id: U(5), body: { content: "When X fails, do Z", type: "lesson" } }]);
    fireEvent.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Reject" }));
    expect(calls).toContainEqual(["reject", U(6)]);
  });

  it("adds a note and edits one", () => {
    state.all = [item(1)];
    render(<MemoryPanel agentId="a" />);
    fireEvent.change(screen.getByLabelText("Add a note"), { target: { value: "Use PDF for reports" } });
    fireEvent.change(screen.getByLabelText("Type of the new note"), { target: { value: "preference" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(calls).toContainEqual(["create", { content: "Use PDF for reports", type: "preference" }]);
    fireEvent.click(screen.getByRole("button", { name: "Edit m1" }));
    fireEvent.change(screen.getByLabelText("Text of m1"), { target: { value: "note 1, edited" } });
    const row = within(screen.getByTestId("memory-item"));
    fireEvent.click(row.getByRole("button", { name: "Save" }));
    expect(calls).toContainEqual(["patch", { id: U(1), body: { content: "note 1, edited" } }]);
  });

  it("bulk delete asks for confirmation, then removes the selected notes", () => {
    state.all = [item(1), item(2), item(3)];
    render(<MemoryPanel agentId="a" />);
    fireEvent.click(screen.getByLabelText("Select m1"));
    fireEvent.click(screen.getByLabelText("Select m3"));
    expect(screen.getByTestId("bulk-bar").textContent).toMatch(/2 selected/);
    fireEvent.click(screen.getByRole("button", { name: "Delete selected" }));
    expect(calls).toEqual([]);
    expect(screen.getByText("Delete them for good?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
    expect(calls).toContainEqual(["bulk", [U(1), U(3)]]);
  });

  it("clear needs a confirmation", () => {
    state.all = [item(1)];
    render(<MemoryPanel agentId="a" />);
    fireEvent.click(screen.getByRole("button", { name: "Clear memory" }));
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Yes, clear" }));
    expect(calls).toContainEqual(["clear", undefined]);
  });

  it("the lesson-review switch and the ceiling go through the prompt settings; the ceiling notice shows when memory is full", () => {
    state.summary = { count: 200, ceiling: 200, pending: 0, ceilingReachedAt: "2026-11-22T00:00:00.000Z", memoryMode: "persistent" };
    render(<MemoryPanel agentId="a" />);
    expect(screen.getByTestId("ceiling-notice").textContent).toMatch(/Memory is full/);
    fireEvent.click(screen.getByRole("switch", { name: /Review lessons/ }));
    expect(calls).toContainEqual(["settings", { memory: { lessonReview: true } }]);
    const settings = within(screen.getByTestId("memory-settings"));
    const ceiling = settings.getByRole("spinbutton");
    fireEvent.change(ceiling, { target: { value: "5" } });
    expect(settings.getByRole("alert").textContent).toMatch(/10 to 1,000/);
    fireEvent.change(ceiling, { target: { value: "300" } });
    fireEvent.click(settings.getByRole("button", { name: "Save" }));
    expect(calls).toContainEqual(["settings", { memory: { ceiling: 300 } }]);
  });

  it("an empty list says so", () => {
    render(<MemoryPanel agentId="a" />);
    expect(screen.getByText("Nothing here")).toBeTruthy();
  });
});
