// @vitest-environment jsdom
import type { ContextMeter as Meter } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Composer } from "../../src/features/conversations/composer";
import { ContextMeter } from "../../src/features/conversations/context-meter";
import { NoteEntry } from "../../src/features/conversations/note-entry";
import { ApiError } from "../../src/shared/api/client";

afterEach(cleanup);
const meter = (over: Partial<Meter> = {}): Meter => ({
  usedTokens: 1_000, windowTokens: 2_000, windowSource: "provider", limitTokens: 2_000, share: 0.5, suggestHandoff: false, costUsd: 0.0123, costPartial: false, measuredModelId: "m1", ...over,
});

describe("ContextMeter (FR-026, R9)", () => {
  it("shows the share as a percentage of the window with the tokens", () => {
    render(<ContextMeter meter={meter()} />);
    expect(screen.getByTestId("meter-text").textContent).toContain("50 %");
    expect(screen.getByTestId("meter-text").textContent).toContain("1,000 / 2,000 tokens");
    expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("50");
    expect(screen.queryByTestId("meter-suggestion")).toBeNull();
  });

  it("shows tokens only — no percentage, no suggestion — when the window is unknown", () => {
    render(<ContextMeter meter={meter({ windowTokens: null, windowSource: null, limitTokens: null, share: null })} />);
    expect(screen.getByTestId("meter-text").textContent).toBe("1,000 tokens used · the model's window size is unknown");
    expect(screen.queryByRole("meter")).toBeNull();
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it("marks an assumed window with ≈", () => {
    render(<ContextMeter meter={meter({ windowTokens: 4_096, windowSource: "assumed_default", limitTokens: 3_686, share: 0.25 })} />);
    expect(screen.getByTestId("meter-text").textContent).toContain("≈ 25 %");
  });

  it("says some costs are unknown when costPartial", () => {
    render(<ContextMeter meter={meter({ costPartial: true })} />);
    expect(screen.getByTestId("meter-cost").textContent).toContain("some costs unknown");
    cleanup();
    render(<ContextMeter meter={meter({ costUsd: 0, costPartial: true })} />);
    expect(screen.getByTestId("meter-cost").textContent).toContain("Cost unknown");
  });

  it("suggests continuing in a new conversation at suggestHandoff, and the button calls back", () => {
    const onHandoff = vi.fn();
    render(<ContextMeter meter={meter({ share: 0.7, usedTokens: 1_400, suggestHandoff: true })} onHandoff={onHandoff} />);
    expect(screen.getByTestId("meter-suggestion").textContent).toContain("getting long");
    fireEvent.click(screen.getByRole("button", { name: "Continue in a new conversation" }));
    expect(onHandoff).toHaveBeenCalledOnce();
  });

  it("says 'measured with <model>' only when it differs from the agent's current model", () => {
    const { rerender } = render(<ContextMeter meter={meter({ measuredModelId: "old-model" })} currentModelId="new-model" />);
    expect(screen.getByTestId("meter-measured").textContent).toBe("measured with old-model");
    rerender(<ContextMeter meter={meter({ measuredModelId: "same" })} currentModelId="same" />);
    expect(screen.queryByTestId("meter-measured")).toBeNull();
  });

  it("marks the send limit when it is lower than the window and explains it", () => {
    render(<ContextMeter meter={meter({ windowTokens: 10_000, windowSource: "runtime_probe", limitTokens: 9_000, share: 0.3 })} />);
    expect(screen.getByTestId("meter-limit")).toBeTruthy();
    expect(screen.getByTestId("meter-limit-text").textContent).toBe("limit: 90 % of the probed window, the rest is kept for the reply");
  });

  it("draws no limit marker when the provider reported the window (limit = window)", () => {
    render(<ContextMeter meter={meter()} />);
    expect(screen.queryByTestId("meter-limit")).toBeNull();
  });
});

describe("a refusal because the conversation is too long", () => {
  it("keeps the typed text and offers to continue in a new conversation", async () => {
    const onSend = vi.fn(() => Promise.reject(new ApiError({ status: 409, code: "CONTEXT_WINDOW_EXCEEDED", message: "This conversation is too long for the model to take another message." })));
    const onHandoff = vi.fn();
    render(<Composer canSend blockedMessage={null} replying={false} onSend={onSend} refusalAction={(e) => (e.code === "CONTEXT_WINDOW_EXCEEDED" ? <button type="button" onClick={onHandoff}>Continue in a new conversation</button> : null)} />);
    const input = screen.getByTestId<HTMLTextAreaElement>("composer-input");
    fireEvent.change(input, { target: { value: "one more thing" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(await screen.findByRole("button", { name: "Continue in a new conversation" }));
    expect(onHandoff).toHaveBeenCalledOnce();
    expect(input.value).toBe("one more thing");
  });

  it("while a handoff note is being written the composer says so and keeps the typed text", () => {
    const reason = "The agent is writing a handoff note. Wait for it or cancel it.";
    const { rerender } = render(<Composer canSend blockedMessage={null} replying={false} onSend={() => Promise.resolve()} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "draft reply" } });
    rerender(<Composer canSend={false} blockedMessage={reason} replying={false} onSend={() => Promise.resolve()} />);
    expect(screen.getByTestId("composer-blocked").textContent).toBe(reason);
    expect(screen.getByTestId<HTMLTextAreaElement>("composer-input").value).toBe("draft reply");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
  });

  it("a restored text (turn.rejected) goes back to the input", () => {
    const { rerender } = render(<Composer canSend blockedMessage={null} replying={false} onSend={() => Promise.resolve()} restore={null} />);
    rerender(<Composer canSend blockedMessage={null} replying={false} onSend={() => Promise.resolve()} restore={{ id: 1, text: "the long message" }} />);
    expect(screen.getByTestId<HTMLTextAreaElement>("composer-input").value).toBe("the long message");
  });

  it("a continue_blocked note with CONTEXT_WINDOW_EXCEEDED offers a new conversation and Discard, not Resume", () => {
    const onHandoff = vi.fn();
    const onDiscard = vi.fn();
    render(<ul><NoteEntry current actions={{ onHandoff, onDiscard, onResume: vi.fn() }} note={{ kind: "continue_blocked", code: "CONTEXT_WINDOW_EXCEEDED", message: "Your waiting messages no longer fit." }} /></ul>);
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue in a new conversation" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onHandoff).toHaveBeenCalledOnce();
    expect(onDiscard).toHaveBeenCalledOnce();
  });
});
