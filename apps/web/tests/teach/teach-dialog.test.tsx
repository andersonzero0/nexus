// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/shared/api/client";

const teach = { mutate: vi.fn(), reset: vi.fn(), isPending: false, isError: false, isSuccess: false, error: null as unknown };
vi.mock("../../src/features/agents/memory/api", () => ({ useTeachMemory: () => teach }));

import { TeachDialog, teachErrorMessage } from "../../src/features/teach/teach-dialog";

// jsdom has no <dialog> methods
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); teach.mutate.mockReset(); teach.reset.mockReset(); teach.isPending = false; teach.isError = false; teach.isSuccess = false; teach.error = null; });

describe("teach dialog", () => {
  it("opens pre-filled with the owner's next message and submits with the link to the conversation and the reply", () => {
    render(<TeachDialog open agentId="a1" link={{ executionId: "e1", conversationId: "c1" }} nextMessage="no, use the staging folder" onClose={vi.fn()} />);
    const text = screen.getByLabelText<HTMLTextAreaElement>("What should it remember?");
    expect(text.value).toBe("no, use the staging folder");
    expect((screen.getByRole<HTMLInputElement>("radio", { name: /Lesson/ })).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Preference/ }));
    fireEvent.click(screen.getByRole("button", { name: "Teach" }));
    expect(teach.mutate).toHaveBeenCalledWith({ content: "no, use the staging folder", type: "preference", executionId: "e1", conversationId: "c1" });
  });

  it("cannot submit an empty note", () => {
    render(<TeachDialog open agentId="a1" link={{ executionId: "e1" }} nextMessage={null} onClose={vi.fn()} />);
    expect((screen.getByRole<HTMLButtonElement>("button", { name: "Teach" })).disabled).toBe(true);
  });

  it("success and error states are explicit", () => {
    teach.isSuccess = true;
    const { unmount } = render(<TeachDialog open agentId="a1" link={{}} nextMessage="x" onClose={vi.fn()} />);
    expect(screen.getByText("Saved. The agent will use it.")).toBeTruthy();
    unmount();
    teach.isSuccess = false; teach.isError = true; teach.error = new ApiError({ status: 409, code: "MEMORY_DISABLED", message: "m" });
    render(<TeachDialog open agentId="a1" link={{}} nextMessage="x" onClose={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toMatch(/does not remember between tasks/);
  });

  it("explains each refusal in plain words", () => {
    expect(teachErrorMessage(new ApiError({ status: 409, code: "MEMORY_CEILING_REACHED", message: "m" }))).toMatch(/full/);
    expect(teachErrorMessage(new ApiError({ status: 409, code: "MEMORY_DUPLICATE", message: "m", context: { ref: "m4" } }))).toMatch(/m4/);
    expect(teachErrorMessage(new Error("x"))).toBeNull();
  });
});
