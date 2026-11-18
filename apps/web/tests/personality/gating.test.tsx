// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadPiixpal = vi.fn<() => Promise<boolean>>();
vi.mock("../../src/shared/personality/piixpal/loader", () => ({ loadPiixpal: () => loadPiixpal() }));

import { PersonalityProvider } from "../../src/shared/personality/provider";
import { DEFAULT_PERSONALITY, PERSONALITY_KEY, readPersonality, writePersonality } from "../../src/shared/personality/schema";
import { EmptyCompanion, FirstRunGuideArt, WaitCompanion } from "../../src/shared/personality/slots";
import { CELEBRATIONS, SPRITES, STICKER_NAMES } from "../../src/shared/personality/catalog";

function mockMedia(flags: { forced?: boolean; reduced?: boolean }): void {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: query.includes("forced-colors") ? (flags.forced ?? false) : query.includes("reduced-motion") ? (flags.reduced ?? false) : false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      onchange: null,
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
}
const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
  });
};
const page = (): ReactElement => (
  <PersonalityProvider>
    <div data-testid="host">
      <EmptyCompanion variant="agents" />
      <FirstRunGuideArt />
    </div>
  </PersonalityProvider>
);

beforeEach(() => {
  localStorage.clear();
  mockMedia({});
  loadPiixpal.mockReset();
  loadPiixpal.mockResolvedValue(true);
});
afterEach(cleanup);

describe("stored preference (T132)", () => {
  it("a value that is not valid JSON or fails the schema gives the default { enabled: true } without throwing", () => {
    for (const raw of ["{not json", '{"enabled":"yes"}', "[]", "null", '{"enabled":1}', ""]) {
      localStorage.setItem(PERSONALITY_KEY, raw);
      expect(() => readPersonality()).not.toThrow();
      expect(readPersonality(), raw).toEqual(DEFAULT_PERSONALITY);
    }
  });
  it("a valid value round-trips, and unreadable storage falls back to the default", () => {
    writePersonality({ enabled: false });
    expect(readPersonality()).toEqual({ enabled: false });
    const broken = { getItem: () => { throw new Error("blocked"); } };
    expect(readPersonality(broken)).toEqual(DEFAULT_PERSONALITY);
  });
});

describe("slots obey the gate", () => {
  it("on: a decorative, click-through box; the sprite element appears once the chunk has loaded", async () => {
    const { container } = render(page());
    await flush();
    const boxes = container.querySelectorAll<HTMLElement>(".nx-personality");
    expect(boxes.length).toBe(2);
    for (const b of boxes) {
      expect(b.getAttribute("aria-hidden")).toBe("true");
      expect(b.style.pointerEvents).toBe("none");
      expect(b.querySelector("piix-sprite")).not.toBeNull();
    }
  });
  it("switched off: slots render nothing and reserve no space", async () => {
    localStorage.setItem(PERSONALITY_KEY, JSON.stringify({ enabled: false }));
    const { container } = render(page());
    await flush();
    expect(container.querySelector("[data-testid=host]")?.children.length).toBe(0);
    expect(loadPiixpal).not.toHaveBeenCalled(); // nothing is even fetched
  });
  it("forced colours: nothing is shown and nothing is fetched", async () => {
    mockMedia({ forced: true });
    const { container } = render(page());
    await flush();
    expect(container.querySelector(".nx-personality")).toBeNull();
    expect(loadPiixpal).not.toHaveBeenCalled();
  });
  it("reduced motion: sprites are still", async () => {
    mockMedia({ reduced: true });
    const { container } = render(page());
    await flush();
    const sprite = container.querySelector("piix-sprite");
    expect(sprite?.hasAttribute("still")).toBe(true);
  });
  it("motion allowed: sprites are not forced still", async () => {
    const { container } = render(page());
    await flush();
    expect(container.querySelector("piix-sprite")?.hasAttribute("still")).toBe(false);
  });
  it("a chunk that fails to load leaves no hole and no error", async () => {
    loadPiixpal.mockResolvedValue(false);
    const { container } = render(page());
    await flush();
    await flush();
    expect(container.querySelector(".nx-personality")).toBeNull();
    expect(container.textContent).toBe("");
  });
  it("a wait companion appears only after 600 ms", async () => {
    vi.useFakeTimers();
    const { container } = render(<PersonalityProvider><WaitCompanion /></PersonalityProvider>);
    expect(container.querySelector(".nx-personality")).toBeNull();
    await act(async () => { vi.advanceTimersByTime(650); await Promise.resolve(); });
    expect(container.querySelector(".nx-personality")).not.toBeNull();
    vi.useRealTimers();
  });
});

describe("catalog", () => {
  it("every celebration uses an allowlisted sticker, and sprites are the small pixel ones", () => {
    for (const name of Object.values(CELEBRATIONS)) expect(STICKER_NAMES).toContain(name);
    for (const s of Object.values(SPRITES)) expect(s.size).toBeLessThanOrEqual(128);
  });
});
