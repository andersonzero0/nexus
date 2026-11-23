// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/shared/api/client";
import { noteErrorMessage, UsageNoteField } from "../../src/features/resources/usage-note-field";

afterEach(cleanup);

describe("usage note field (FR-024)", () => {
  it("shows the stored note and a counter out of 200; saving sends the trimmed text", () => {
    const onSave = vi.fn();
    render(<UsageNoteField value="use for invoices only" isSaving={false} error={null} onSave={onSave} />);
    expect((screen.getByLabelText<HTMLTextAreaElement>("When should an agent use this?")).value).toBe("use for invoices only");
    expect(screen.getByTestId("note-counter").textContent).toBe("21 / 200");
    expect((screen.getByRole<HTMLButtonElement>("button", { name: "Save note" })).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("When should an agent use this?"), { target: { value: "  only for the month end  " } });
    expect(screen.getByTestId("note-counter").textContent).toBe("22 / 200");
    fireEvent.submit(screen.getByRole("form", { name: "Usage note" }));
    expect(onSave).toHaveBeenCalledWith("only for the month end");
  });

  it("an empty note removes it (null)", () => {
    const onSave = vi.fn();
    render(<UsageNoteField value="old" isSaving={false} error={null} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText("When should an agent use this?"), { target: { value: "   " } });
    fireEvent.submit(screen.getByRole("form", { name: "Usage note" }));
    expect(onSave).toHaveBeenCalledWith(null);
  });

  it("more than 200 characters is refused in the field, with an alert, and cannot be saved", () => {
    const onSave = vi.fn();
    render(<UsageNoteField value={null} isSaving={false} error={null} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText("When should an agent use this?"), { target: { value: "x".repeat(201) } });
    expect(screen.getByRole("alert").textContent).toMatch(/at most 200/);
    expect(screen.getByTestId("note-counter").textContent).toBe("201 / 200");
    expect((screen.getByRole<HTMLButtonElement>("button", { name: "Save note" })).disabled).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "Usage note" }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows the server's refusal and a saving state", () => {
    const { rerender } = render(<UsageNoteField value="a" isSaving={false} error={new ApiError({ status: 422, code: "NOTE_TOO_LONG", message: "m", context: { max: 200 } })} onSave={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toMatch(/at most 200/);
    rerender(<UsageNoteField value="a" isSaving error={null} onSave={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
    expect(noteErrorMessage(null)).toBeNull();
    expect(noteErrorMessage(new Error("boom"))).toBe("boom");
  });
});
