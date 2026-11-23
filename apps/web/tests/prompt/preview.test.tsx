// @vitest-environment jsdom
import type { PromptPreview } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mutate = vi.fn();
const state = { isPending: false, isError: false, error: null as unknown, data: undefined as PromptPreview | undefined };
vi.mock("../../src/features/prompt/api", () => ({ usePromptPreview: () => ({ mutate, ...state }) }));

import { PreviewView, PromptPreviewPanel } from "../../src/features/prompt/preview";

afterEach(() => { cleanup(); mutate.mockReset(); state.data = undefined; state.isPending = false; state.isError = false; });

const preview: PromptPreview = {
  layers: [{ kind: "base", text: "BASE", tokens: 349 }, { kind: "context", text: "CTX", tokens: 14 }, { kind: "card", text: "CARD", tokens: 60 }, { kind: "instructions", text: "be brief", tokens: 5 }],
  system: "BASE\nCTX\n\nCARD\n\nbe brief", totalTokens: 428,
  tools: { sent: [{ key: "clock.now", tokens: 40, why: "all" }, { key: "fs.read", tokens: 60, why: "group" }], leftOut: [{ key: "browser.navigate", reason: "group_not_selected" }, { key: "desktop.mouse", reason: "pin_not_permitted" }], totalTokens: 100, selectionActive: true },
  memory: [], reductions: ["card_descriptions_shortened"], fits: true, limitTokens: 29491, windowTokens: 32768, sampleRequestUsed: true, basedOnCurrentGrants: true, baseVersion: 1,
};

describe("preview", () => {
  it("lists the layers with sizes and the total, tools sent and left out with reasons", () => {
    render(<PreviewView preview={preview} />);
    const items = within(screen.getByTestId("preview-layers")).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual(["Base rules349 tokens", "Today and you14 tokens", "Where you work60 tokens", "Your instructions5 tokens"]);
    expect(screen.getByText(/about 428 tokens/)).toBeTruthy();
    expect(screen.getByTestId("preview-tools-sent").textContent).toContain("clock.now, fs.read");
    const left = screen.getByTestId("preview-tools-left-out").textContent;
    expect(left).toContain("browser.navigate: not relevant to this request");
    expect(left).toContain("desktop.mouse: pinned, but the agent may not use it");
    expect(screen.getByText(/card_descriptions_shortened/)).toBeTruthy();
    expect(screen.queryByTestId("preview-not-fitting")).toBeNull();
    expect(screen.queryByTestId("preview-empty-request-note")).toBeNull();
  });

  it("explains that the selection was shown for an empty request, and warns when the prompt does not fit", () => {
    render(<PreviewView preview={{ ...preview, sampleRequestUsed: false, fits: false }} />);
    expect(screen.getByTestId("preview-empty-request-note").textContent).toMatch(/empty request/);
    expect(screen.getByTestId("preview-not-fitting").textContent).toMatch(/does not fit/);
  });

  it("shows the full text only on request", () => {
    render(<PreviewView preview={preview} />);
    expect(screen.queryByTestId("preview-system")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the full text" }));
    expect(screen.getByTestId("preview-system").textContent).toBe(preview.system);
  });

  it("the sample request box sends the request, or nothing when empty", () => {
    render(<PromptPreviewPanel agentId="a" />);
    fireEvent.click(screen.getByRole("button", { name: "Show preview" }));
    expect(mutate).toHaveBeenLastCalledWith({});
    fireEvent.change(screen.getByLabelText("Sample request (optional)"), { target: { value: "open the report" } });
    fireEvent.click(screen.getByRole("button", { name: "Show preview" }));
    expect(mutate).toHaveBeenLastCalledWith({ sampleRequest: "open the report" });
  });

  it("explicit loading and error states", () => {
    state.isPending = true;
    const { unmount } = render(<PromptPreviewPanel agentId="a" />);
    expect(screen.getByText("Building the preview…", { selector: "span" })).toBeTruthy();
    unmount();
    state.isPending = false; state.isError = true; state.error = new Error("nope");
    render(<PromptPreviewPanel agentId="a" />);
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
