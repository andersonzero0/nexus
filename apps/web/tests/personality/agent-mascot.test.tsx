// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/shared/personality/piixpal/loader", () => ({ loadPiixpal: () => Promise.resolve(true) }));

import { AgentMascot, mascotFor } from "../../src/shared/personality/agent-mascot";
import { PersonalityProvider } from "../../src/shared/personality/provider";
import { writePersonality } from "../../src/shared/personality/schema";

function media(reduced: boolean): void {
  window.matchMedia = (query: string): MediaQueryList =>
    ({ matches: query.includes("reduced-motion") ? reduced : false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList;
}
async function show(agentId: string, state: "idle" | "working" | "needs_you" | "asleep" = "idle") {
  const view = render(<PersonalityProvider><AgentMascot agentId={agentId} state={state} /></PersonalityProvider>);
  await act(async () => { await Promise.resolve(); });
  return view;
}

beforeEach(() => { localStorage.clear(); media(false); });
afterEach(cleanup);

describe("AgentMascot", () => {
  it("renders nothing when personality is off", async () => {
    writePersonality({ enabled: false });
    const { container } = await show("11111111-1111-4111-8111-111111111111");
    expect(container.querySelector("[data-personality]")).toBeNull();
  });

  it("picks the same sprite for the same agent id, and always one of the four", async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`);
    const names = ids.map(mascotFor);
    expect(ids.map(mascotFor)).toEqual(names);
    expect(new Set(names).size).toBeGreaterThan(1);
    for (const n of names) expect(["nori", "pip", "kuro", "mochi"]).toContain(n);
    const view = await show(ids[0] ?? "");
    expect(view.container.querySelector("piix-sprite")?.getAttribute("name")).toBe(names[0]);
  });

  it("is aria-hidden", async () => {
    const { container } = await show("22222222-2222-4222-8222-222222222222", "working");
    expect(container.querySelector("[data-personality]")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("stays still under reduced motion, even while working", async () => {
    media(true);
    const { container } = await show("22222222-2222-4222-8222-222222222222", "working");
    expect(container.querySelector("piix-sprite")?.hasAttribute("still")).toBe(true);
  });

  it("moves while working and rests when idle", async () => {
    const a = await show("33333333-3333-4333-8333-333333333333", "working");
    expect(a.container.querySelector("piix-sprite")?.hasAttribute("still")).toBe(false);
    cleanup();
    const b = await show("33333333-3333-4333-8333-333333333333", "idle");
    expect(b.container.querySelector("piix-sprite")?.hasAttribute("still")).toBe(true);
  });
});
