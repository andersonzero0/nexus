import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnouncerProvider, POLITE_GAP_MS, coalesce, useAnnounce, type Announcer } from "../../src/shared/a11y/announcer";

let announcer: Announcer;
function Probe() { announcer = useAnnounce(); return null; }
const regions = () => ({ polite: document.querySelector('[data-live-announcer="polite"]'), assertive: document.querySelector('[data-live-announcer="assertive"]') });

describe("announcer (T020)", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z")); render(<AnnouncerProvider><Probe /></AnnouncerProvider>); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("renders one polite and one assertive region, both marked data-live-announcer", () => {
    expect(regions().polite?.getAttribute("aria-live")).toBe("polite");
    expect(regions().assertive?.getAttribute("aria-live")).toBe("assertive");
    expect(document.querySelectorAll("[data-live-announcer]")).toHaveLength(2);
  });

  it("speaks the first polite message at once and throttles the next to the gap", () => {
    act(() => { announcer.polite("Agent Researcher added"); vi.advanceTimersByTime(0); });
    expect(regions().polite?.textContent).toBe("Agent Researcher added");
    act(() => { announcer.polite("Machine Lab is running"); vi.advanceTimersByTime(POLITE_GAP_MS - 1); });
    expect(regions().polite?.textContent).toBe("Agent Researcher added");
    act(() => { vi.advanceTimersByTime(2); });
    expect(regions().polite?.textContent).toBe("Machine Lab is running");
  });

  it("coalesces a burst into one summary", () => {
    act(() => { announcer.polite("first"); vi.advanceTimersByTime(0); });
    act(() => { announcer.polite("a"); announcer.polite("b"); announcer.polite("c"); vi.advanceTimersByTime(POLITE_GAP_MS); });
    expect(regions().polite?.textContent).toBe("3 changes: a; b; c");
    expect(coalesce(["only"])).toBe("only");
  });

  it("assertive messages are immediate and repeatable", () => {
    act(() => { announcer.assertive("Access could not be removed"); });
    expect(regions().assertive?.textContent).toBe("Access could not be removed");
    act(() => { announcer.assertive("Access could not be removed"); });
    expect(regions().assertive?.textContent.startsWith("Access could not be removed")).toBe(true);
    expect(screen.queryAllByRole("alert")).toHaveLength(1);
  });

  it("useAnnounce outside the provider fails loudly", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<Probe />, { container: document.createElement("div") })).toThrow(/inside <AnnouncerProvider>/);
    spy.mockRestore();
  });
});
