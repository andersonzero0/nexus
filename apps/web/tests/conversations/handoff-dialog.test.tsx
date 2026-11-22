// @vitest-environment jsdom
import type { Handoff } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const start = vi.fn();
const cancel = vi.fn();
const confirm = vi.fn();
vi.mock("../../src/features/conversations/api", () => ({
  useStartHandoff: () => ({ mutate: start, isPending: false, isError: false, error: null }),
  useCancelHandoff: () => ({ mutate: cancel, isPending: false, isError: false, error: null }),
  useConfirmHandoff: () => ({ mutate: confirm, isPending: false, isError: false, error: null }),
}));

import { HandoffDialog } from "../../src/features/conversations/handoff-dialog";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); start.mockReset(); cancel.mockReset(); confirm.mockReset(); });

const CONV = "00000000-0000-4000-8000-000000000001";
const handoff = (over: Partial<Handoff> = {}): Handoff => ({ id: "00000000-0000-4000-8000-000000000002", mode: "agent", status: "generating", draft: null, error: null, turnId: null, toConversationId: null, createdAt: "2026-01-01T10:00:00.000Z", ...over });
const setup = (h: Handoff | null, extra: { onClose?: () => void; onOpen?: (id: string) => void } = {}) =>
  render(<HandoffDialog conversationId={CONV} handoff={h} open onClose={extra.onClose ?? (() => undefined)} onOpenConversation={extra.onOpen} />);

describe("HandoffDialog (FR-025..FR-027)", () => {
  it("asks the agent for a note, or lets the owner write it", () => {
    setup(null);
    fireEvent.click(screen.getByRole("button", { name: "Ask the agent to write it" }));
    expect(start).toHaveBeenCalledWith("agent");
    fireEvent.click(screen.getByRole("button", { name: "Write it myself" }));
    expect(start).toHaveBeenCalledWith("manual");
  });

  it("while generating: says so and can cancel", () => {
    setup(handoff());
    expect(screen.getByRole("status").textContent).toContain("writing a handoff note");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledWith(handoff().id);
    expect(screen.queryByTestId("handoff-note")).toBeNull(); // no draft yet
  });

  it("ready: the draft is editable and the edited text is what gets confirmed, then the new conversation opens", async () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    confirm.mockImplementation((_vars: unknown, opts: { onSuccess: (r: { conversation: { id: string } }) => void }) => { opts.onSuccess({ conversation: { id: "new-conversation" } }); });
    setup(handoff({ status: "ready", draft: "We chose option A." }), { onOpen, onClose });
    const note = screen.getByTestId<HTMLTextAreaElement>("handoff-note");
    expect(note.value).toBe("We chose option A.");
    fireEvent.change(note, { target: { value: "  We chose option A.\nNext: roll out.  " } });
    fireEvent.click(screen.getByRole("button", { name: "Start new conversation" }));
    await waitFor(() => { expect(confirm).toHaveBeenCalled(); });
    expect(confirm.mock.calls[0]?.[0]).toEqual({ handoffId: handoff().id, note: "We chose option A.\nNext: roll out." });
    expect(onOpen).toHaveBeenCalledWith("new-conversation");
    expect(onClose).toHaveBeenCalled();
  });

  it("ready: an empty note cannot be confirmed", () => {
    setup(handoff({ mode: "manual", status: "ready", draft: "" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start new conversation" }).disabled).toBe(true);
  });

  it("ready: Discard note cancels the handoff", () => {
    setup(handoff({ status: "ready", draft: "x" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard note" }));
    expect(cancel).toHaveBeenCalledWith(handoff().id, expect.anything());
  });

  it("failed: says why and offers to try again or to write it yourself", () => {
    setup(handoff({ status: "failed", error: { code: "PROVIDER_ERROR", message: "the model was unreachable" } }));
    expect(screen.getByRole("alert").textContent).toContain("the model was unreachable");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(start).toHaveBeenCalledWith("agent");
    fireEvent.click(screen.getByRole("button", { name: "Write it myself" }));
    expect(start).toHaveBeenCalledWith("manual");
  });

  it("shows the note as plain text, never as HTML", () => {
    setup(handoff({ status: "ready", draft: "<img src=x onerror=alert(1)> <b>bold</b>" }));
    expect(screen.getByTestId<HTMLTextAreaElement>("handoff-note").value).toBe("<img src=x onerror=alert(1)> <b>bold</b>");
    expect(document.querySelector("dialog img")).toBeNull();
    expect(document.querySelector("dialog b")).toBeNull();
  });
});
