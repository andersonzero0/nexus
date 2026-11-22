// @vitest-environment jsdom
import type { ConversationEvent, ExecutionEvent, PendingMessage } from "@nexus/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: unknown }) => createElement("a", { href: "#x" }, children as never) }));

import { MessageList } from "../../src/features/conversations/message-list";
import { PendingChips } from "../../src/features/conversations/pending-chips";
import { projectChat, type TurnView } from "../../src/features/conversations/model/project";

afterEach(cleanup);
const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T = U(100);
const x = (seq: number, type: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}): ExecutionEvent =>
  ({ id: U(seq), executionId: T, seq, at: `2026-01-01T10:00:${String(seq).padStart(2, "0")}.000Z`, actor: "platform", type, payload, ...extra }) as unknown as ExecutionEvent;
const turn = (state: TurnView["state"], events: ExecutionEvent[]): TurnView => ({ id: T, number: 1, kind: "reply", state, events });
const delivered = x(1, "conversation.message_delivered", { messageId: U(500), ordinal: 1, text: "check the clock", stepIndex: null }, { actor: "user" });
const render_ = (turns: TurnView[], events: ConversationEvent[] = []): void => {
  render(createElement(MessageList, { entries: projectChat({ turns, events }), hasOlder: false, loadingOlder: false, onLoadOlder: () => undefined }));
};

describe("interruptions (US6, FR-029)", () => {
  it("an interrupted turn says so with its reason, and the running call becomes 'outcome unknown'", () => {
    render_([turn("interrupted", [
      delivered,
      x(2, "tool.requested", { toolKey: "clock.now", paramsMasked: {} }, { toolInvocationId: U(7) }),
      x(3, "tool.executing", {}, { toolInvocationId: U(7) }),
      x(4, "execution.state_changed", { from: "running", to: "interrupted", reason: "the platform stopped while a tool call was running; its outcome is unknown" }),
    ])]);
    expect(screen.getByTestId("turn-end").getAttribute("data-state")).toBe("interrupted");
    expect(screen.getByTestId("turn-end").textContent).toContain("Interrupted.");
    expect(screen.getByTestId("turn-end").textContent).toContain("its outcome is unknown");
    expect(screen.getByText(/outcome unknown/i)).toBeTruthy();
  });

  it("a stopped turn says 'Stopped.' and a failed one 'did not finish' with the error", () => {
    render_([turn("cancelled", [delivered, x(2, "execution.state_changed", { from: "running", to: "cancelled", reason: "cancelled by user" })])]);
    expect(screen.getByTestId("turn-end").textContent).toContain("Stopped.");
    cleanup();
    render_([turn("failed", [delivered, x(2, "execution.error", { code: "PROVIDER_ERROR", message: "the model was unreachable" })])]);
    expect(screen.getByTestId("turn-end").textContent).toContain("The reply did not finish.");
    expect(screen.getByTestId("turn-end").textContent).toContain("the model was unreachable");
  });

  it("a limit names which limit the agent reached", () => {
    render_([turn("failed", [delivered, x(2, "limit.reached", { limit: "max_steps", value: 25 }), x(3, "execution.error", { code: "LIMIT_REACHED", message: "Limit reached: max_steps" })])]);
    expect(screen.getByTestId("turn-end").textContent).toContain("The agent reached its max steps limit");
    cleanup();
    // the runtime can fail the turn on its own heartbeat: only the error says which limit
    render_([turn("failed", [delivered, x(2, "execution.error", { code: "LIMIT_REACHED", message: "The execution limit was reached" })])]);
    expect(screen.getByTestId("turn-end").textContent).toContain("reached one of its limits");
  });

  it("a call that never got a result is not shown as running once its turn ended", () => {
    const chat = projectChat({ turns: [turn("interrupted", [delivered, x(2, "tool.requested", { toolKey: "clock.now", paramsMasked: {} }, { toolInvocationId: U(8) }), x(3, "tool.executing", {}, { toolInvocationId: U(8) })])], events: [] });
    expect(chat.find((e) => e.kind === "tool")).toMatchObject({ status: "outcome_unknown" });
    const queued = projectChat({ turns: [turn("cancelled", [delivered, x(2, "tool.requested", { toolKey: "clock.now", paramsMasked: {} }, { toolInvocationId: U(9) })])], events: [] });
    expect(queued.find((e) => e.kind === "tool")).toMatchObject({ status: "cancelled" });
  });

  it("pending chips come from the conversation detail, so they survive a reload", () => {
    const pending: PendingMessage[] = [{ id: U(600), ordinal: 2, text: "do not lose me", createdAt: "2026-01-01T10:00:00.000Z" }];
    const { unmount } = render(createElement(PendingChips, { pending }));
    expect(screen.getByTestId("pending-chip").textContent).toContain("do not lose me");
    unmount();
    render(createElement(PendingChips, { pending })); // "reload": a fresh mount from the same detail
    expect(screen.getByTestId("pending-chip").textContent).toContain("do not lose me");
  });

  it("a turn the provider rejected shows 'not sent', not a failed reply", () => {
    render_([{ ...turn("failed", [delivered, x(2, "execution.error", { code: "CONTEXT_WINDOW_EXCEEDED", message: "too long" })]), excluded: true }]);
    expect(screen.getByTestId("turn-rejected").textContent).toContain("was not sent");
    expect(screen.queryByTestId("turn-end")).toBeNull();
    expect(screen.queryByTestId("user-message")).toBeNull();
  });
});
