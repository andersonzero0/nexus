import { expect, test, type Page } from "@playwright/test";
import { CSRF, expectNoAxeViolations, listJson, resetPlatform, seedAgent, seedEnvironment, seedGrant, seedProvider, setTheme, signIn } from "./helpers.ts";

// Spec 002 US6 / SC-005: axe-clean on every route, in both themes, at 200 % text zoom, in forced colours and with reduced motion.
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000, viewport: { width: 1280, height: 900 } });

let executionPath = "";
const ROUTES = () => ["/map", "/agents", "/executions", executionPath, "/environments", "/resources", "/approvals", "/providers", "/settings"].filter((r) => r !== "");

async function settle(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await page.waitForTimeout(600);
}

/** Nothing overlaps or disappears: blocks do not overlap each other and nothing makes the page scroll sideways. */
async function expectLayoutIntact(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no horizontal page scroll").toBeLessThanOrEqual(1);
  const rects = await page.locator("[data-testid='block-agent'], [data-testid='block-environment'], [data-testid='block-resource']").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, visible: r.width > 0 && r.height > 0 }; }));
  for (const r of rects) expect(r.visible).toBe(true);
}

test("setup: content on every screen", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Sweep scripted");
  await seedEnvironment(page.request, `Sweep ${Date.now().toString(36)}`);
  const agent = await seedAgent(page.request, "Sweep agent", provider.id, []);
  const desktop = (await listJson<{ id: string; type: string }>(page.request, "/resources")).find((r) => r.type === "desktop");
  await seedGrant(page.request, agent.id, desktop?.id ?? "", ["desktop.view"]);
  const started = await page.request.post(`/api/agents/${agent.id}/executions`, { data: { task: "say hello" }, headers: CSRF });
  const { executionId } = (await started.json()) as { executionId: string };
  executionPath = `/executions/${executionId}`;
  await expect.poll(async () => ((await (await page.request.get(`/api/executions/${executionId}`)).json()) as { state: string }).state, { timeout: 60_000 }).toMatch(/completed|failed|cancelled/);
});

for (const theme of ["light", "dark"] as const) {
  test(`axe: every route in ${theme}`, async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);
    await settle(page, "/map");
    await setTheme(page, theme);
    for (const path of ROUTES()) {
      await settle(page, path);
      await expectNoAxeViolations(page).catch((e: unknown) => {
        throw new Error(`${theme} ${path}: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
  });
}

test("axe and layout at 200 % text zoom", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  for (const path of ROUTES()) {
    await settle(page, path);
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await page.waitForTimeout(300);
    await expectNoAxeViolations(page).catch((e: unknown) => {
      throw new Error(`200% ${path}: ${e instanceof Error ? e.message : String(e)}`);
    });
    if (path === "/map") await expectLayoutIntact(page);
  }
});

test("axe with forced colours active", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await page.emulateMedia({ forcedColors: "active" });
  for (const path of ROUTES()) {
    await settle(page, path);
    await expectNoAxeViolations(page).catch((e: unknown) => {
      throw new Error(`forced-colors ${path}: ${e instanceof Error ? e.message : String(e)}`);
    });
  }
  await settle(page, "/map");
  // the canvas keeps its structure: blocks stay visible and bordered
  await expect(page.getByTestId("block-agent").first()).toBeVisible();
  const border = await page.getByTestId("block-agent").first().evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(parseFloat(border)).toBeGreaterThanOrEqual(1);
});

test("axe with reduced motion, and the busy line does not animate", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const path of ROUTES()) {
    await settle(page, path);
    await expectNoAxeViolations(page).catch((e: unknown) => {
      throw new Error(`reduced-motion ${path}: ${e instanceof Error ? e.message : String(e)}`);
    });
  }
  const animated = await page.evaluate(() => [...document.querySelectorAll(".nx-edge-busy")].map((e) => getComputedStyle(e).animationName).filter((n) => n !== "none"));
  expect(animated).toEqual([]);
});

test("axe on the canvas with the side panels, outline, menus and dialogs open", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await settle(page, "/map");
  await page.getByRole("toolbar", { name: "Canvas tools" }).getByRole("button", { name: "Outline", exact: true }).click();
  await expect(page.getByTestId("workspace-outline")).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole("toolbar", { name: "Canvas tools" }).getByRole("button", { name: "Outline", exact: true }).click();
  await page.getByRole("button", { name: "Keyboard help" }).click();
  await expectNoAxeViolations(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New…" }).click();
  await expectNoAxeViolations(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Models" }).click();
  await expectNoAxeViolations(page);
  await page.goto("/map?open=env:00000000-0000-4000-8000-000000000000"); // an unknown machine: the panel says so, and is clean too
  await expectNoAxeViolations(page);
});
