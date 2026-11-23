// @vitest-environment jsdom
import type { RunPromptRecord } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const query = { data: undefined as RunPromptRecord | null | undefined, isPending: false, isError: false, error: null as unknown, refetch: vi.fn() };
vi.mock("../../src/features/prompt/api", () => ({ useRunPrompt: () => query }));

import { RunPromptDisclosure, RunPromptPanel, RunPromptView } from "../../src/features/prompt/run-prompt-panel";

afterEach(cleanup);

const record: RunPromptRecord = {
  baseMode: "default", baseVersion: 1,
  layers: [{ kind: "base", tokens: 349 }, { kind: "context", tokens: 14 }, { kind: "card", tokens: 60 }, { kind: "memory", tokens: 30 }, { kind: "instructions", tokens: 5 }],
  totalTokens: 458, system: "You work for the owner…\nbe brief",
  memory: [{ ref: "m1", type: "lesson", itemId: "00000000-0000-4000-8000-000000000001" }],
  toolsSent: ["clock.now", "fs.read"], toolsFound: ["sheet.read"], aids: ["tools.find"],
  toolsLeftOut: [{ key: "browser.navigate", reason: "group_not_selected" }, { key: "desktop.mouse", reason: "over_budget" }],
  reductions: ["card_descriptions_shortened"], excerptChars: 3200, reminder: { sentAt: "2026-11-23T12:00:00.000Z", kind: "failure" }, frameRefresh: "memory_changed",
};

describe("run prompt view", () => {
  it("shows base mode and version, layer sizes and the total", () => {
    render(<RunPromptView record={record} />);
    expect(screen.getByTestId("prompt-base").textContent).toMatch(/Default.*version 1/);
    const layers = within(screen.getByTestId("prompt-layers")).getAllByRole("listitem");
    expect(layers.map((l) => l.textContent)).toEqual(["Base rules349 tokens", "Today and you14 tokens", "Where you work60 tokens", "Memory notes30 tokens", "Your instructions5 tokens"]);
    expect(screen.getByText(/about 458 tokens/)).toBeTruthy();
  });

  it("tells how long a tool output may be before it is cut", () => {
    render(<RunPromptView record={record} />);
    expect(screen.getByTestId("prompt-excerpt-chars").textContent).toContain("about 3,200 characters");
  });

  it("keeps the full system text collapsed until asked", () => {
    render(<RunPromptView record={record} />);
    expect(screen.queryByTestId("prompt-system")).toBeNull();
    const toggle = screen.getByRole("button", { name: /Show the full text/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByTestId("prompt-system").textContent).toBe(record.system);
    expect(screen.getByRole("button", { name: /Hide the full text/ }).getAttribute("aria-expanded")).toBe("true");
  });

  it("lists tools sent, found and left out with the reason, and the reductions", () => {
    render(<RunPromptView record={record} />);
    expect(screen.getByTestId("prompt-tools-sent").textContent).toContain("clock.now, fs.read");
    expect(screen.getByTestId("prompt-tools-found").textContent).toContain("sheet.read");
    const left = screen.getByTestId("prompt-tools-left-out").textContent;
    expect(left).toContain("browser.navigate: not relevant to the request");
    expect(left).toContain("desktop.mouse: over the tool budget");
    expect(screen.getByTestId("prompt-reductions").textContent).toContain("card_descriptions_shortened");
    expect(screen.getByTestId("prompt-memory").textContent).toContain("m1 (lesson)");
    expect(screen.getByTestId("prompt-reminder").textContent).toContain("failure");
  });

  it("says when the base was off", () => {
    render(<RunPromptView record={{ ...record, baseMode: "off", baseVersion: null }} />);
    expect(screen.getByTestId("prompt-base").textContent).toMatch(/Off.*no platform rules/);
  });
});

describe("run prompt panel states", () => {
  it("not recorded for a run that started before the feature", () => {
    query.isPending = false; query.isError = false; query.data = null;
    render(<RunPromptPanel executionId="x" />);
    expect(screen.getByTestId("prompt-not-recorded").textContent).toMatch(/not recorded/);
  });
  it("loading and error", () => {
    query.isPending = true;
    const { unmount } = render(<RunPromptPanel executionId="x" />);
    expect(screen.getByText("Loading the prompt…")).toBeTruthy();
    unmount();
    query.isPending = false; query.isError = true; query.error = new Error("boom");
    render(<RunPromptPanel executionId="x" />);
    expect(screen.getByRole("alert")).toBeTruthy();
  });
  it("the disclosure loads nothing until opened", () => {
    query.isPending = false; query.isError = false; query.data = record;
    render(<RunPromptDisclosure executionId="x" />);
    expect(screen.queryByTestId("run-prompt")).toBeNull();
    const details = screen.getByTestId<HTMLDetailsElement>("run-prompt-details");
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(screen.getByTestId("run-prompt")).toBeTruthy();
  });
});
