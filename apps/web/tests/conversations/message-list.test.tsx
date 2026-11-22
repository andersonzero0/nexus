// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> }));

import { MessageList } from "../../src/features/conversations/message-list";
import type { ChatEntry } from "../../src/features/conversations/model/project";

afterEach(cleanup);

const tool = (over: Partial<Extract<ChatEntry, { kind: "tool" }>> = {}): ChatEntry => ({
  kind: "tool", key: "t1", turnId: "turn-1", invocationId: "i1", toolKey: "clock.now", status: "succeeded", paramsMasked: { timezone: "UTC" }, resultSummary: "12:00", error: null, denyReason: null,
  resourceId: null, captureIds: [], at: "2026-01-01T10:00:00.000Z", endedAt: null, durationMs: 12, ...over,
});
const base = { hasOlder: false, loadingOlder: false, onLoadOlder: () => undefined };

describe("MessageList", () => {
  it("is a log region, with owner and agent messages as text", () => {
    render(<MessageList {...base} entries={[
      { kind: "user", key: "u", turnId: "t", messageId: "m", ordinal: 1, text: "<b>hi</b>", at: "2026-01-01T10:00:00.000Z", stepIndex: null },
      { kind: "agent", key: "a", turnId: "t", text: "hello <script>x</script>", at: "2026-01-01T10:00:01.000Z" },
    ]} />);
    expect(screen.getByRole("log", { name: "Conversation" })).toBeTruthy();
    // model/owner text is rendered as plain text, never HTML
    expect(screen.getByText("<b>hi</b>")).toBeTruthy();
    expect(screen.getByText("hello <script>x</script>")).toBeTruthy();
    expect(document.querySelector("b")).toBeNull();
  });

  it("tool entries are collapsed by default and expand with the timeline detail", () => {
    render(<MessageList {...base} entries={[tool()]} />);
    const entry = screen.getByTestId("tool-entry");
    const toggle = within(entry).getByRole("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("12:00")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("12:00")).toBeTruthy();
    expect(screen.getByText(/timezone/)).toBeTruthy();
  });

  it("links to the live view while a call runs, and to the captures afterwards; an expired capture says so", () => {
    const { rerender } = render(<MessageList {...base} entries={[tool({ status: "running", resultSummary: null })]} />);
    fireEvent.click(within(screen.getByTestId("tool-entry")).getByRole("button"));
    expect(screen.getByText("Watch it live")).toBeTruthy();
    rerender(<MessageList {...base} entries={[tool({ status: "succeeded", captureIds: ["cap-1"] })]} />);
    expect(screen.getByText("Open the run and its captures")).toBeTruthy();
    const img = screen.getByAltText("Capture taken during this call");
    fireEvent.error(img);
    expect(screen.getByText("Capture expired")).toBeTruthy();
  });

  it("shows a state label for every tool outcome", () => {
    const statuses = ["failed", "denied", "waiting_for_approval", "held", "outcome_unknown"] as const;
    render(<MessageList {...base} entries={statuses.map((s, i) => tool({ key: `k${String(i)}`, status: s }))} />);
    for (const label of ["failed", "denied", "waiting for approval", "held", "outcome unknown"]) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  });

  it("loads older turns on demand and renders interruption and not-delivered entries", () => {
    const onLoadOlder = vi.fn();
    render(<MessageList {...base} hasOlder onLoadOlder={onLoadOlder} entries={[
      { kind: "turn_end", key: "e", turnId: "t", state: "interrupted", code: "INTERRUPTED", reason: "A tool call's outcome is unknown", at: "" },
      { kind: "not_delivered", key: "n", text: "lost text", at: "" },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: "Show earlier messages" }));
    expect(onLoadOlder).toHaveBeenCalled();
    expect(screen.getByTestId("turn-end").textContent).toContain("Interrupted");
    expect(screen.getByTestId("not-delivered").textContent).toContain("Not delivered: the agent was deleted");
  });

  it("a continue_blocked note offers Resume and Discard, only on the latest one", () => {
    const onResume = vi.fn();
    const onDiscard = vi.fn();
    const blocked = (key: string): ChatEntry => ({ kind: "note", key, at: "", note: { kind: "continue_blocked", code: "AGENT_DISABLED", message: "The agent is disabled" } });
    render(<MessageList {...base} noteActions={{ onResume, onDiscard }} entries={[blocked("a"), blocked("b")]} />);
    expect(screen.getAllByRole("button", { name: "Resume" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onResume).toHaveBeenCalled();
    expect(onDiscard).toHaveBeenCalled();
  });
});
