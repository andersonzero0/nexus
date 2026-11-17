import type { ExecutionEvent, ResourceSummary } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { currentInUse, inUseLabel, latestInput, overlayMark, visualTarget } from "../src/features/monitor/monitor-model";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ENV_A = U(100);
const ENV_B = U(101);
const res = (n: number, type: string, originId: string | null, name = type): ResourceSummary =>
  ({ id: U(n), type, originKind: originId ? "environment" : "host", originId, name, status: "available", exclusive: true, capabilities: [], agentCount: 1, createdAt: "2026-01-01T00:00:00.000Z" }) as ResourceSummary;
const ev = (seq: number, type: string, payload: Record<string, unknown>): ExecutionEvent =>
  ({ id: U(900 + seq), executionId: U(999), seq, at: "2026-01-01T00:00:00.000Z", actor: "gateway", type, payload }) as unknown as ExecutionEvent;

const desktopA = res(1, "desktop", ENV_A, "Desktop");
const browserA = res(2, "browser", ENV_A, "Browser");
const desktopB = res(3, "desktop", ENV_B, "Other desktop");
const hostFs = res(4, "filesystem", null, "Host files");

describe("visual target", () => {
  it("is null when the execution used no visual resource (timeline-only layout)", () => {
    expect(visualTarget([hostFs.id], [], [desktopA, browserA, hostFs])).toBeNull();
    expect(visualTarget([], [], [desktopA])).toBeNull();
  });

  it("finds the environment from scope and picks its desktop resource", () => {
    expect(visualTarget([browserA.id, desktopA.id], [], [desktopA, browserA])).toEqual({ environmentId: ENV_A, desktopResourceId: desktopA.id, resourceIds: [desktopA.id, browserA.id] });
  });

  it("counts resources that events show were used even when not in scope", () => {
    expect(visualTarget([], [ev(1, "resource.in_use", { resourceId: desktopA.id, resourceType: "desktop" })], [desktopA])?.environmentId).toBe(ENV_A);
  });

  it("follows the most recently used environment", () => {
    const events = [ev(1, "resource.in_use", { resourceId: desktopA.id, resourceType: "desktop" }), ev(2, "resource.in_use", { resourceId: desktopB.id, resourceType: "desktop" })];
    expect(visualTarget([desktopA.id, desktopB.id], events, [desktopA, desktopB])?.environmentId).toBe(ENV_B);
  });

  it("ignores visual resources that do not belong to an environment", () => {
    expect(visualTarget([U(7)], [], [res(7, "desktop", null)])).toBeNull();
  });
});

describe("in-use label", () => {
  it("shows the last resource in use and clears on release or when the run ends", () => {
    const used = [ev(1, "resource.in_use", { resourceId: browserA.id, resourceType: "browser" })];
    expect(inUseLabel(used, [browserA])).toBe("Browser");
    expect(currentInUse([...used, ev(2, "resource.released", { resourceId: browserA.id, exclusive: true })])).toBeNull();
    expect(currentInUse([...used, ev(2, "resource.released", { resourceId: desktopA.id, exclusive: true })])).toBe(browserA.id);
    expect(currentInUse([...used, ev(3, "execution.state_changed", { from: "running", to: "completed", activity: "finished" })])).toBeNull();
  });
});

describe("input overlay", () => {
  const click = ev(5, "input.activity", { resourceId: desktopA.id, kind: "click", x: 640, y: 180 }) as Extract<ExecutionEvent, { type: "input.activity" }>;
  it("takes the latest input of the desktop resource only", () => {
    const other = ev(6, "input.activity", { resourceId: desktopB.id, kind: "key", keys: ["Enter"] });
    expect(latestInput([click, other], desktopA.id)?.seq).toBe(5);
    expect(latestInput([click], null)).toBeNull();
  });
  it("maps pixels to percentages of the desktop, clamped", () => {
    expect(overlayMark(click, { width: 1280, height: 720 })).toMatchObject({ kind: "click", leftPct: 50, topPct: 25 });
    const off = ev(7, "input.activity", { resourceId: desktopA.id, kind: "click", x: 5000, y: -4 }) as Extract<ExecutionEvent, { type: "input.activity" }>;
    expect(overlayMark(off, { width: 1280, height: 720 })).toMatchObject({ leftPct: 100, topPct: 0 });
  });
  it("labels keyboard actions without a pointer and never invents text", () => {
    const type = ev(8, "input.activity", { resourceId: desktopA.id, kind: "type", textMasked: "hel**" }) as Extract<ExecutionEvent, { type: "input.activity" }>;
    expect(overlayMark(type, null)).toEqual({ kind: "type", leftPct: null, topPct: null, label: "Typing: hel**" });
    const key = ev(9, "input.activity", { resourceId: desktopA.id, kind: "key", keys: ["Ctrl", "L"] }) as Extract<ExecutionEvent, { type: "input.activity" }>;
    expect(overlayMark(key, null).label).toBe("Keys: Ctrl+L");
  });
  it("shows no pointer when the resolution is unknown", () => {
    expect(overlayMark(click, null)).toMatchObject({ leftPct: null, topPct: null });
  });
});
