import { describe, expect, it } from "vitest";
import { ratio, rawValue, type Theme } from "./css-tokens";

// contracts/design-tokens.md §4 — every required pair, both themes (FR-028, SC-005).
const THEMES: Theme[] = ["light", "dark"];
const STATUSES = ["active", "attention", "danger", "success", "progress", "paused", "neutral"] as const;
const SURFACES = ["--nx-bg", "--nx-surface-1", "--nx-surface-2", "--nx-surface-3", "--nx-canvas-bg", "--nx-sidebar-bg", "--nx-row-hover", "--nx-row-selected"] as const;
const ANNOTATIONS = ["paper", "sun", "mint", "sky", "rose", "ink"] as const;

describe.each(THEMES)("contrast (%s)", (theme) => {
  it.each(SURFACES.flatMap((s) => (["--nx-ink-1", "--nx-ink-2"] as const).map((ink) => [ink, s] as const)))("%s on %s ≥ 4.5:1", (ink, surface) => {
    expect(ratio(theme, ink, surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("accent-ink on accent ≥ 4.5:1", () => {
    expect(ratio(theme, "--nx-accent-ink", "--nx-accent")).toBeGreaterThanOrEqual(4.5);
  });

  it.each(STATUSES)("status %s: ink on soft ≥ 4.5:1 and mark on surface-1/2 ≥ 3:1", (s) => {
    expect(ratio(theme, `--nx-status-${s}-ink`, `--nx-status-${s}-soft`)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(theme, `--nx-status-${s}`, "--nx-surface-1")).toBeGreaterThanOrEqual(3);
    expect(ratio(theme, `--nx-status-${s}`, "--nx-surface-2")).toBeGreaterThanOrEqual(3);
  });

  it.each(["--nx-bg", "--nx-surface-1", "--nx-surface-2", "--nx-surface-3", "--nx-canvas-bg", "--nx-accent-soft", "--nx-sidebar-bg", "--nx-row-hover", "--nx-row-selected"] as const)("focus on %s ≥ 3:1", (surface) => {
    expect(ratio(theme, "--nx-focus", surface)).toBeGreaterThanOrEqual(3);
  });

  it.each(["--nx-edge", "--nx-edge-active", "--nx-edge-unavailable"] as const)("%s on canvas-bg ≥ 3:1", (edge) => {
    expect(ratio(theme, edge, "--nx-canvas-bg")).toBeGreaterThanOrEqual(3);
  });

  it.each(["--nx-bg", "--nx-surface-1", "--nx-surface-2", "--nx-surface-3", "--nx-canvas-bg"] as const)("line-strong on %s ≥ 3:1", (surface) => {
    expect(ratio(theme, "--nx-line-strong", surface)).toBeGreaterThanOrEqual(3);
  });

  it.each(ANNOTATIONS)("ink-1 on annotation-%s ≥ 4.5:1", (a) => {
    expect(ratio(theme, "--nx-ink-1", `--nx-annotation-${a}`)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("token tables", () => {
  it("the contrast calculator is not vacuous", () => {
    expect(ratio("light", "--nx-surface-1", "--nx-surface-1")).toBeCloseTo(1, 5);
    expect(ratio("light", "--nx-ink-1", "--nx-surface-1")).toBeGreaterThan(12);
    expect(ratio("light", "--nx-ink-3", "--nx-bg")).toBeLessThan(4.5); // ink-3 is non-text only
  });

  it("define every required role for both themes", () => {
    for (const theme of THEMES) for (const name of ["--nx-bg", "--nx-ink-1", "--nx-focus", "--nx-accent", "--nx-canvas-bg"]) expect(rawValue(theme, name)).toBeTruthy();
  });
});
