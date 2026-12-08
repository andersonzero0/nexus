import { expect, test } from "@playwright/test";
import { resetPlatform, seedAgent, seedProvider, setTheme, signIn } from "./helpers.ts";

// UI phase 1 (ADR-0011): screenshots of the new shell to look at, plus the two hard checks (no sideways scroll, no console errors).
// Not a visual-regression gate: images land in test-results/shell/ for a human to open.
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

const PAGES = ["/agents", "/environments", "/resources", "/executions", "/settings"] as const;
const SIZES = [
  { name: "375", width: 375, height: 812 },
  { name: "1280", width: 1280, height: 800 },
] as const;

test("setup: one provider and one agent so the lists are not empty", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Shell scripted");
  await seedAgent(page.request, "Shell agent", provider.id, []);
});

for (const size of SIZES) {
  for (const theme of ["light", "dark"] as const) {
    test(`shell screens at ${size.name} px, ${theme}`, async ({ page }) => {
      const errors: string[] = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => { errors.push(e.message); });
      await page.setViewportSize({ width: size.width, height: size.height });
      await signIn(page);
      await setTheme(page, theme);
      for (const path of PAGES) {
        await page.goto(path);
        await expect(page.getByRole("main")).toBeVisible();
        await page.waitForTimeout(400);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${path} scrolls sideways at ${size.name}px`).toBeLessThanOrEqual(1);
        await page.screenshot({ path: `test-results/shell/${path.slice(1)}-${size.name}-${theme}.png`, fullPage: true });
      }
      if (size.width < 768) {
        await page.goto("/agents");
        await page.getByRole("button", { name: "Open navigation" }).click();
        await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
        await page.screenshot({ path: `test-results/shell/drawer-${size.name}-${theme}.png` });
        await page.keyboard.press("Escape");
        await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
      }
      expect(errors, "console errors").toEqual([]);
    });
  }
}
