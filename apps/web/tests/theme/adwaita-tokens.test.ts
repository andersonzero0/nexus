import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { rawValue, type Theme } from "./css-tokens";

const THEMES: Theme[] = ["light", "dark"];
const FONTS = readFileSync(resolve(import.meta.dirname, "../../src/shared/theme/fonts.css"), "utf8");

describe.each(THEMES)("Adwaita layout tokens (%s)", (theme) => {
  it.each(["--nx-headerbar-height", "--nx-column-max", "--nx-sidebar-bg", "--nx-row-hover", "--nx-row-selected", "--nx-radius-window", "--nx-radius-pill"])("%s resolves", (name) => {
    expect(rawValue(theme, name)).toBeTruthy();
  });

  it("header bar is 2.75rem and reading column 40rem", () => {
    expect(rawValue(theme, "--nx-headerbar-height")).toBe("2.75rem");
    expect(rawValue(theme, "--nx-column-max")).toBe("40rem");
  });
});

describe("fonts", () => {
  it("UI font is Inter and the wordmark follows the display font", () => {
    expect(FONTS).toMatch(/--nx-font-ui:\s*"Inter Variable"/);
    expect(FONTS).toMatch(/--nx-font-wordmark:\s*var\(--nx-font-display\)/);
  });
});
