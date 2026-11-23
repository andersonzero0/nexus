// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const labels = { data: [] as Array<{ label: string; note: string | null; createdAt: string }> };
const add = { mutate: vi.fn(), isPending: false, isError: false, error: null as unknown };
const remove = { mutate: vi.fn(), isPending: false, isError: false, error: null as unknown };
vi.mock("../../src/features/quality/api", () => ({ useExecutionLabels: () => labels, useAddLabel: () => add, useRemoveLabel: () => remove }));

import { LabelMenu } from "../../src/features/quality/label-menu";

afterEach(cleanup);
beforeEach(() => { labels.data = []; add.mutate.mockReset(); remove.mutate.mockReset(); });

describe("label menu", () => {
  it("opening and picking a label is two clicks", () => {
    render(<LabelMenu executionId="e1" />);
    fireEvent.click(screen.getByRole("button", { name: "Mark a problem" }));
    fireEvent.click(screen.getByRole("button", { name: "Said it was done without doing it" }));
    expect(add.mutate).toHaveBeenCalledWith({ label: "done_without_doing" }, expect.anything());
  });

  it("sends the optional note with the label", () => {
    render(<LabelMenu executionId="e1" />);
    fireEvent.click(screen.getByRole("button", { name: "Mark a problem" }));
    fireEvent.change(screen.getByLabelText(/Note \(optional/), { target: { value: " it never ran the test " } });
    fireEvent.click(screen.getByRole("button", { name: "Made something up" }));
    expect(add.mutate).toHaveBeenCalledWith({ label: "invented", note: "it never ran the test" }, expect.anything());
  });

  it("a label already set is pressed and a second click removes it", () => {
    labels.data = [{ label: "other", note: null, createdAt: "2026-11-23T10:00:00.000Z" }];
    render(<LabelMenu executionId="e1" />);
    fireEvent.click(screen.getByRole("button", { name: "Mark a problem" }));
    const b = screen.getByRole("button", { name: /Something else/ });
    expect(b.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(b);
    expect(remove.mutate).toHaveBeenCalledWith("other");
    expect(add.mutate).not.toHaveBeenCalled();
  });

  it("offers Teach this after a label is saved, when teaching is possible", () => {
    const onTeach = vi.fn();
    add.mutate.mockImplementation((_b: unknown, o: { onSuccess: () => void }) => { o.onSuccess(); });
    render(<LabelMenu executionId="e1" onTeach={onTeach} />);
    expect(screen.queryByTestId("label-teach-offer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mark a problem" }));
    fireEvent.click(screen.getByRole("button", { name: "Did more than I asked" }));
    fireEvent.click(screen.getByRole("button", { name: "Teach this" }));
    expect(onTeach).toHaveBeenCalled();
  });

  it("does not offer Teach this when the agent cannot learn", () => {
    add.mutate.mockImplementation((_b: unknown, o: { onSuccess: () => void }) => { o.onSuccess(); });
    render(<LabelMenu executionId="e1" />);
    fireEvent.click(screen.getByRole("button", { name: "Mark a problem" }));
    fireEvent.click(screen.getByRole("button", { name: "Made something up" }));
    expect(screen.queryByRole("button", { name: "Teach this" })).toBeNull();
  });
});
