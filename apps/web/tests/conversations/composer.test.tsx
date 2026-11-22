// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/shared/api/client";
import { Composer, type ComposerProps } from "../../src/features/conversations/composer";

afterEach(cleanup);

const setup = (over: Partial<ComposerProps> = {}) => {
  const onSend = vi.fn<(t: string) => Promise<unknown>>(() => Promise.resolve());
  render(<Composer canSend blockedMessage={null} replying={false} onSend={onSend} {...over} />);
  const input = screen.getByTestId<HTMLTextAreaElement>("composer-input");
  return { onSend, input };
};

describe("Composer", () => {
  it("Enter sends the trimmed text and clears the input", async () => {
    const { onSend, input } = setup();
    fireEvent.change(input, { target: { value: "  hello there  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => { expect(onSend).toHaveBeenCalledWith("hello there"); });
    await waitFor(() => { expect(input.value).toBe(""); });
  });

  it("Shift+Enter adds a line and sends nothing", () => {
    const { onSend, input } = setup();
    fireEvent.change(input, { target: { value: "line one" } });
    const prevented = !fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(prevented).toBe(false); // the browser inserts the newline
    expect(onSend).not.toHaveBeenCalled();
  });

  it("never sends empty or whitespace-only text", () => {
    const { onSend, input } = setup();
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "  \n  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
  });

  it("blocks over 20,000 characters and states the limit", () => {
    const { onSend, input } = setup();
    fireEvent.change(input, { target: { value: "x".repeat(20_001) } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("at most 20,000 characters");
  });

  it("a refusal keeps the text and shows the server's message", async () => {
    const onSend = vi.fn(() => Promise.reject(new ApiError({ status: 422, code: "AGENT_DISABLED", message: "The agent is disabled" })));
    render(<Composer canSend blockedMessage={null} replying={false} onSend={onSend} />);
    const input = screen.getByTestId<HTMLTextAreaElement>("composer-input");
    fireEvent.change(input, { target: { value: "please" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => { expect(screen.getByTestId("composer-error").textContent).toContain("The agent is disabled"); });
    expect(input.value).toBe("please");
  });

  it("while sending is blocked the input is disabled with the explanation, and the typed text is kept", () => {
    const { rerender } = render(<Composer canSend blockedMessage={null} replying={false} onSend={() => Promise.resolve()} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "keep me" } });
    rerender(<Composer canSend={false} blockedMessage="The agent is writing a handoff note. Wait for it or cancel it." replying={false} onSend={() => Promise.resolve()} />);
    const input = screen.getByTestId<HTMLTextAreaElement>("composer-input");
    expect(input.disabled).toBe(true);
    expect(input.value).toBe("keep me");
    expect(screen.getByTestId("composer-blocked").textContent).toContain("writing a handoff note");
  });

  it("while the agent replies it says what a send does, and offers Stop", () => {
    const onStop = vi.fn();
    setup({ replying: true, onStop });
    expect(screen.getByText(/delivered at its next step/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalled();
  });

  it("restored text goes before what is already typed, separated by a blank line", () => {
    const { rerender } = render(<Composer canSend blockedMessage={null} replying={false} onSend={() => Promise.resolve()} restore={null} />);
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "typed later" } });
    rerender(<Composer canSend blockedMessage={null} replying={false} onSend={() => Promise.resolve()} restore={{ id: 1, text: "first\n\nsecond" }} />);
    expect(screen.getByTestId<HTMLTextAreaElement>("composer-input").value).toBe("first\n\nsecond\n\ntyped later");
    // the same restore is applied once
    rerender(<Composer canSend blockedMessage={null} replying={false} onSend={() => Promise.resolve()} restore={{ id: 1, text: "first\n\nsecond" }} />);
    expect(screen.getByTestId<HTMLTextAreaElement>("composer-input").value).toBe("first\n\nsecond\n\ntyped later");
  });
});
