// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: unknown }) => <a href="#x">{children as never}</a> }));

import { ToolEntry } from "../../src/features/conversations/tool-entry";
import type { ChatEntry } from "../../src/features/conversations/model/project";

afterEach(cleanup);

const entry = (captureIds: string[]): Extract<ChatEntry, { kind: "tool" }> => ({
  kind: "tool", key: "k1", turnId: "t1", invocationId: "i1", toolKey: "browser.screenshot", status: "succeeded", paramsMasked: {}, resultSummary: "ok", error: null,
  denyReason: null, resourceId: null, captureIds, at: "2026-11-23T10:00:00.000Z", endedAt: null, durationMs: 12,
});

describe("tool captures in the chat", () => {
  it("shows the capture without expanding the tool entry", () => {
    render(<ul><ToolEntry entry={entry(["c1"])} /></ul>);
    const img = screen.getByAltText("Capture taken during this call") as HTMLImageElement;
    expect(img.src).toContain("/api/captures/c1/image");
    expect(screen.getByRole("button", { name: /browser.screenshot/ }).getAttribute("aria-expanded")).toBe("false");
  });

  it("lets the owner open the image at full size", () => {
    render(<ul><ToolEntry entry={entry(["c1"])} /></ul>);
    const link = screen.getByRole("link", { name: /open capture at full size/i });
    expect(link.getAttribute("href")).toBe("/api/captures/c1/image");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("shows 'Capture expired' when the image no longer loads", () => {
    render(<ul><ToolEntry entry={entry(["c1"])} /></ul>);
    fireEvent.error(screen.getByAltText("Capture taken during this call"));
    expect(screen.getByText("Capture expired")).toBeTruthy();
    expect(screen.queryByAltText("Capture taken during this call")).toBeNull();
  });

  it("shows nothing extra for a call without captures", () => {
    render(<ul><ToolEntry entry={entry([])} /></ul>);
    expect(screen.queryByAltText("Capture taken during this call")).toBeNull();
  });
});
