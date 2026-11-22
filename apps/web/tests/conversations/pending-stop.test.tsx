// @vitest-environment jsdom
import type { PendingMessage } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/shared/api/client";
import { Composer } from "../../src/features/conversations/composer";
import { NoteEntry } from "../../src/features/conversations/note-entry";
import { PendingChips } from "../../src/features/conversations/pending-chips";
import { projectChat } from "../../src/features/conversations/model/project";

afterEach(cleanup);
const msg = (n: number, text: string): PendingMessage => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, ordinal: n, text, createdAt: "2026-01-01T10:00:00.000Z" });

describe("pending messages", () => {
  it("shows what waits for the agent, in the order sent, and nothing when empty", () => {
    const { rerender } = render(<PendingChips pending={[msg(2, "first"), msg(3, "second")]} />);
    expect(screen.getAllByTestId("pending-chip").map((c) => c.textContent)).toEqual([expect.stringContaining("first"), expect.stringContaining("second")]);
    expect(screen.getAllByText("Waiting for the agent")).toHaveLength(2);
    rerender(<PendingChips pending={[]} />);
    expect(screen.queryByTestId("pending-chips")).toBeNull();
  });

  it("a chip turns into a delivered message when the conversation.message_delivered event arrives", () => {
    const T = "00000000-0000-4000-8000-000000000100";
    const before = projectChat({ turns: [{ id: T, number: 1, kind: "reply", state: "running", events: [] }], events: [] });
    expect(before).toEqual([]);
    const delivered = { id: "00000000-0000-4000-8000-000000000101", executionId: T, seq: 5, at: "2026-01-01T10:00:00.000Z", actor: "user", type: "conversation.message_delivered", payload: { messageId: msg(2, "x").id, ordinal: 2, text: "also check D", stepIndex: 1 } };
    const after = projectChat({ turns: [{ id: T, number: 1, kind: "reply", state: "running", events: [delivered as never] }], events: [] });
    expect(after).toEqual([expect.objectContaining({ kind: "user", text: "also check D", stepIndex: 1 })]);
  });
});

describe("Stop and the queue limit", () => {
  it("Stop puts the discarded texts back in the input, joined by a blank line, before what is already typed", () => {
    const { rerender } = render(<Composer canSend blockedMessage={null} replying onSend={() => Promise.resolve()} onStop={() => undefined} restore={null} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "typing now" } });
    rerender(<Composer canSend blockedMessage={null} replying onSend={() => Promise.resolve()} onStop={() => undefined} restore={{ id: 7, text: ["one", "two"].join("\n\n") }} />);
    expect(screen.getByTestId<HTMLTextAreaElement>("composer-input").value).toBe("one\n\ntwo\n\ntyping now");
  });

  it("PENDING_QUEUE_FULL explains that the agent must catch up first, and keeps the text", async () => {
    const onSend = vi.fn(() => Promise.reject(new ApiError({ status: 409, code: "PENDING_QUEUE_FULL", message: "The agent already has 10 messages waiting. Let it catch up first." })));
    render(<Composer canSend blockedMessage={null} replying onSend={onSend} />);
    const input = screen.getByTestId<HTMLTextAreaElement>("composer-input");
    fireEvent.change(input, { target: { value: "eleventh" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => { expect(screen.getByTestId("composer-error").textContent).toContain("catch up first"); });
    expect(screen.getByTestId("composer-error").textContent).toContain("wait for it to take what is already waiting");
    expect(input.value).toBe("eleventh");
  });

  it("a continue_blocked note shows its reason with Resume (keyboard reachable) and Discard", () => {
    const onResume = vi.fn();
    const onDiscard = vi.fn();
    render(<ul><NoteEntry current actions={{ onResume, onDiscard }} note={{ kind: "continue_blocked", code: "AGENT_DISABLED", message: "The agent is disabled, so your waiting message was not sent." }} /></ul>);
    expect(screen.getByRole("alert").textContent).toContain("The agent is disabled");
    const resume = screen.getByRole("button", { name: "Resume" });
    resume.focus();
    expect(document.activeElement).toBe(resume);
    fireEvent.click(resume);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onResume).toHaveBeenCalledOnce();
    expect(onDiscard).toHaveBeenCalledOnce();
  });
});
