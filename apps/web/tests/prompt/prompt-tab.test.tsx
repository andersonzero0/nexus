// @vitest-environment jsdom
import type { AgentPromptSettings } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/shared/api/client";

const settings = { data: undefined as AgentPromptSettings | undefined, isPending: false, isError: false, error: null as unknown, refetch: vi.fn() };
const save = { mutate: vi.fn(), isPending: false, isError: false, isSuccess: false, error: null as unknown };
const dismiss = { mutate: vi.fn(), isPending: false, isError: false, error: null as unknown };
const base = { data: undefined as { version: number; coreText: string } | undefined, isPending: false };

vi.mock("../../src/features/prompt/api", () => ({
  useAgentPromptSettings: () => settings,
  useSavePromptSettings: () => save,
  useDismissPromptNotice: () => dismiss,
  useBasePrompt: () => base,
  usePromptPreview: () => ({ mutate: vi.fn(), isPending: false, isError: false, data: undefined, error: null }),
  useCreatePromptTests: () => ({ mutate: vi.fn(), isPending: false, isError: false, data: undefined, error: null }),
  usePromptTest: () => ({ isPending: false, isError: false, data: null }),
}));

vi.mock("../../src/features/agents/api", () => ({ useTools: () => ({ data: [] }) }));

import { basePatch, customEmptyMessage, PromptTab } from "../../src/features/prompt/prompt-tab";

afterEach(cleanup);
beforeEach(() => {
  save.mutate.mockReset(); dismiss.mutate.mockReset();
  save.isError = false; save.isSuccess = false; save.error = null;
  base.data = undefined;
});

const settingsOf = (over: Partial<AgentPromptSettings> = {}): AgentPromptSettings => ({
  baseMode: "default", customText: null, customBasedOnVersion: null, currentDefaultVersion: 1, newerDefault: null, remindersEnabled: true,
  memory: { lessonReview: false, ceiling: 200 }, tools: { selectionEnabled: true, limitCount: 12, limitTokens: 1500, pinned: [] }, rev: 1, ...over,
});

describe("base prompt tab", () => {
  it("shows the three modes as a radio group with the current one checked", () => {
    settings.data = settingsOf();
    render(<PromptTab agentId="a" />);
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(["default", "custom", "off"]);
    expect((screen.getByRole<HTMLInputElement>("radio", { name: /Default/ })).checked).toBe(true);
    expect(screen.getByText(/version 1/)).toBeTruthy();
    expect((screen.getByRole<HTMLButtonElement>("button", { name: "Save" })).disabled).toBe(true);
  });

  it("Custom opens an editor pre-filled with the stored copy and saves mode + text", () => {
    settings.data = settingsOf({ baseMode: "default", customText: "MY RULES", customBasedOnVersion: 1 });
    render(<PromptTab agentId="a" />);
    fireEvent.click(screen.getByRole("radio", { name: /Custom/ }));
    const editor = screen.getByLabelText<HTMLTextAreaElement>("Your rules");
    expect(editor.value).toBe("MY RULES");
    fireEvent.change(editor, { target: { value: "MY RULES 2" } });
    fireEvent.submit(screen.getByRole("form", { name: "Base prompt" }));
    expect(save.mutate).toHaveBeenCalledWith({ baseMode: "custom", customText: "MY RULES 2" });
  });

  it("an empty Custom text shows the error that points to Off and cannot be saved", () => {
    settings.data = settingsOf({ baseMode: "custom", customText: "x", customBasedOnVersion: 1 });
    render(<PromptTab agentId="a" />);
    fireEvent.change(screen.getByLabelText("Your rules"), { target: { value: "   " } });
    expect(screen.getByRole("alert").textContent).toMatch(/Choose Off/);
    expect((screen.getByRole<HTMLButtonElement>("button", { name: "Save" })).disabled).toBe(true);
  });

  it("Off saves only the mode (the Custom copy is kept on the server)", () => {
    settings.data = settingsOf({ customText: "MINE", customBasedOnVersion: 1 });
    render(<PromptTab agentId="a" />);
    fireEvent.click(screen.getByRole("radio", { name: /Off/ }));
    fireEvent.submit(screen.getByRole("form", { name: "Base prompt" }));
    expect(save.mutate).toHaveBeenCalledWith({ baseMode: "off" });
  });

  it("a newer default shows a notice with Compare (line diff), Reset and Dismiss", () => {
    settings.data = settingsOf({ baseMode: "custom", customText: "line one\nline two", customBasedOnVersion: 1, currentDefaultVersion: 2, newerDefault: { version: 2, publishedAt: "2026-12-01" } });
    base.data = { version: 2, coreText: "line one\nline 2" };
    render(<PromptTab agentId="a" />);
    expect(screen.getByTestId("newer-default").textContent).toMatch(/newer version \(v2\)/);
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    const diff = screen.getByTestId("base-diff");
    expect(diff.querySelectorAll("[data-diff='remove']")).toHaveLength(1);
    expect(diff.querySelectorAll("[data-diff='add']")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Reset to the default" }));
    expect(save.mutate).toHaveBeenCalledWith({ baseMode: "default" });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismiss.mutate).toHaveBeenCalled();
  });

  it("no notice when there is no newer default; loading and error states are explicit", () => {
    settings.data = settingsOf();
    const { unmount } = render(<PromptTab agentId="a" />);
    expect(screen.queryByTestId("newer-default")).toBeNull();
    unmount();
    settings.isPending = true;
    const second = render(<PromptTab agentId="a" />);
    expect(screen.getByText("Loading the prompt settings…")).toBeTruthy();
    second.unmount();
    settings.isPending = false; settings.isError = true; settings.error = new Error("boom");
    render(<PromptTab agentId="a" />);
    expect(screen.getByRole("alert")).toBeTruthy();
    settings.isError = false;
  });

  it("pure helpers", () => {
    expect(basePatch("custom", "t")).toEqual({ baseMode: "custom", customText: "t" });
    expect(basePatch("off", "t")).toEqual({ baseMode: "off" });
    expect(customEmptyMessage(new ApiError({ status: 422, code: "CUSTOM_BASE_EMPTY", message: "m" }))).toMatch(/Off/);
    expect(customEmptyMessage(new Error("x"))).toBeNull();
  });
});
