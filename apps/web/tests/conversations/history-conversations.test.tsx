// @vitest-environment jsdom
import type { HistoryItem } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

let pages: Array<{ items: HistoryItem[]; nextCursor: string | null }> = [];
vi.mock("../../src/features/history/api", () => ({
  useHistory: () => ({ data: { pages }, isPending: false, isError: false, isSuccess: true, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn() }),
}));
vi.mock("../../src/features/agents/api", () => ({ useAgents: () => ({ data: [] }) }));
vi.mock("../../src/features/executions/live-cache", () => ({ useExecutionsListLive: () => undefined }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children, to, params }: { children: unknown; to: string; params?: Record<string, string> }) => <a href={`${to}${params ? `?${JSON.stringify(params)}` : ""}`}>{children as never}</a> }));

import { HistoryPage } from "../../src/features/history/history-page";

afterEach(cleanup);
const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const task: HistoryItem = {
  kind: "execution", sortAt: "2026-01-02T10:00:00.000Z",
  execution: { id: U(10), agent: { id: U(1), name: "Helper" }, task: "a plain task", state: "completed", activity: "finished", startedAt: null, endedAt: null, createdAt: "2026-01-02T10:00:00.000Z", durationMs: 1200, estCostUsd: 0.01 },
};
const conversation = (toolTurns = 2, replies = 2): HistoryItem => ({
  kind: "conversation", sortAt: "2026-01-02T11:00:00.000Z",
  conversation: {
    id: U(20), title: "Planning chat", agent: { id: U(1), name: "Helper" }, toolTurns, lastToolTurnAt: "2026-01-02T11:00:00.000Z", costUsd: 0.2, costPartial: false,
    replies: Array.from({ length: replies }, (_, i) => ({ id: U(30 + i), number: 22 - i, state: "completed" as const, createdAt: "2026-01-02T11:00:00.000Z", endedAt: null, task: `tool request ${String(i)}` })),
  },
});

describe("history with conversations (SC-007)", () => {
  it("the conversation title opens the chat in the main pane", () => {
    pages = [{ items: [conversation()], nextCursor: null }];
    render(<HistoryPage />);
    const link = within(screen.getByTestId("history-conversation")).getByRole("link", { name: "Planning chat" });
    expect(link.getAttribute("href")).toContain("/c/$conversationId");
    expect(link.getAttribute("href")).toContain(U(20));
  });

  it("renders a conversation as ONE entry that expands to its tool-using replies, each opening the execution page", () => {
    pages = [{ items: [conversation(), task], nextCursor: null }];
    render(<HistoryPage />);
    const entries = screen.getAllByRole("listitem").filter((li) => li.hasAttribute("data-testid") || li.hasAttribute("data-state"));
    expect(entries).toHaveLength(2);
    const item = screen.getByTestId("history-conversation");
    expect(item.textContent).toContain("Planning chat");
    expect(item.textContent).toContain("2 replies used tools");
    expect(screen.queryAllByTestId("history-conversation-reply")).toHaveLength(0); // collapsed
    fireEvent.click(within(item).getByRole("button", { name: "Show replies" }));
    const replies = screen.getAllByTestId("history-conversation-reply");
    expect(replies).toHaveLength(2);
    expect(replies[0]?.querySelector("a")?.getAttribute("href")).toContain(U(30));
    fireEvent.click(within(item).getByRole("button", { name: "Hide replies" }));
    expect(screen.queryAllByTestId("history-conversation-reply")).toHaveLength(0);
  });

  it("says when a conversation has more tool-using replies than are listed, and keeps tasks as they were", () => {
    pages = [{ items: [conversation(25, 20), task], nextCursor: null }];
    render(<HistoryPage />);
    fireEvent.click(screen.getByRole("button", { name: "Show replies" }));
    expect(screen.getByText(/other 5 replies/)).toBeTruthy();
    const taskItem = screen.getByText(/a plain task/).closest("li");
    expect(taskItem?.getAttribute("data-state")).toBe("completed");
  });
});
