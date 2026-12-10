import { expect, test, type Page } from "@playwright/test";
import { expectNoAxeViolations, resetPlatform, seedAgent, seedProvider, setTheme, signIn } from "./helpers.ts";

// Spec 002 US1: one identity across every screen, both themes (quickstart R1).
test.describe.configure({ mode: "serial" });

const SCREENS = [
  { path: "/", heading: /./ },
  { path: "/agents", heading: "Agents" },
  { path: "/executions", heading: "Executions" },
  { path: "/environments", heading: "Environments" },
  { path: "/resources", heading: "Resources" },
  { path: "/approvals", heading: "Approvals" },
  { path: "/providers", heading: "Model providers" },
  { path: "/settings", heading: "Settings" },
] as const;

const fontOf = (page: Page, selector: string): Promise<string> => page.locator(selector).first().evaluate((el) => getComputedStyle(el).fontFamily);

test("first visit follows the system dark preference and the choice persists", async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: "dark" });
  const page = await context.newPage();
  await signIn(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: "Theme: system" }).click(); // system → light
  await expect(page.getByRole("button", { name: "Theme: light" })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/light/);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/light/);
  await expect(page.getByRole("button", { name: "Theme: light" })).toBeVisible();
  await context.close();
});

test("sign-in screen uses the identity (wordmark, display title) and is axe-clean", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");
  await page.getByLabel("Passphrase").waitFor();
  expect(await fontOf(page, "main span[aria-hidden]")).toContain("Bricolage Grotesque");
  await expectNoAxeViolations(page);
  await context.close();
});

for (const theme of ["light", "dark"] as const) {
  test(`every screen shares type, icons and status vocabulary in ${theme}`, async ({ page }) => {
    await signIn(page);
    await resetPlatform(page.request);
    const provider = await seedProvider(page.request, `Identity ${theme}`);
    await seedAgent(page.request, `Identity agent ${theme}`, provider.id);
    await setTheme(page, theme);
    for (const { path, heading } of SCREENS) {
      await page.goto(path);
      await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
      const h1 = page.getByRole("heading", { level: 1 });
      await expect(h1).toBeVisible();
      if (heading !== /./) await expect(h1).toHaveText(heading);
      expect(await fontOf(page, "h1"), `${path} h1`).toContain("Bricolage Grotesque");
      expect(await fontOf(page, "body"), `${path} body`).toContain("Geist");
      // every icon on the screen comes from the one set
      const foreign = await page.locator("svg").evaluateAll((svgs) => svgs.filter((s) => !s.classList.contains("lucide") && !s.closest("[data-heroui-icon], .react-flow__controls, .react-flow__attribution") && s.getAttribute("aria-hidden") !== "true" && s.closest("button, a, [role=status]") !== null && !s.closest(".heroui-spinner, [data-slot=spinner]")).length);
      expect(foreign, `${path}: icons outside Lucide`).toBe(0);
      // every status mark carries a visible label and an icon
      const marks = page.locator(".nx-status-mark");
      for (let i = 0; i < (await marks.count()); i++) {
        const mark = marks.nth(i);
        expect(((await mark.textContent()) ?? "").trim().length, `${path} status mark text`).toBeGreaterThan(0);
        await expect(mark.locator("svg.lucide")).toHaveCount(1);
      }
      await expectNoAxeViolations(page);
    }
    // ids, keys and logs use the mono face: the base rule applies to code-like elements
    const mono = await page.evaluate(() => {
      const el = document.createElement("code");
      document.body.append(el);
      const family = getComputedStyle(el).fontFamily;
      el.remove();
      return family;
    });
    expect(mono).toContain("Geist Mono");
  });
}
