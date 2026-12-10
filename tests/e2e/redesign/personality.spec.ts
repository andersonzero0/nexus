import { expect, test, type Page } from "@playwright/test";
import { CSRF, expectNoAxeViolations, resetPlatform, seedAgent, seedProvider, signIn } from "./helpers.ts";

// Spec 002 US7: personality that delights without getting in the way (quickstart R7, SC-009).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000, viewport: { width: 1440, height: 1000 } });

const characters = (page: Page) => page.locator("[data-personality]");
const sprites = (page: Page) => page.locator(".nx-personality[data-loaded='true'] piix-sprite");

async function turnOff(page: Page): Promise<void> {
  await page.goto("/settings");
  await page.getByRole("switch", { name: /Characters and stickers/ }).uncheck();
}

test("characters show on the empty agents page and the empty canvas, and nowhere information lives", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
  await page.evaluate(() => { localStorage.removeItem("nexus.personality"); localStorage.removeItem("nexus.workspace.v1"); });

  await page.goto("/agents");
  await expect(page.getByRole("heading", { name: "No agents yet" })).toBeVisible();
  await expect(sprites(page)).toHaveCount(1, { timeout: 15_000 });
  await expect(characters(page).first()).toHaveAttribute("aria-hidden", "true");
  expect(await characters(page).first().evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  await expectNoAxeViolations(page);

  await page.goto("/map");
  await expect(page.getByTestId("first-run")).toBeVisible();
  await expect(page.getByTestId("first-run").locator(".nx-personality[data-loaded='true'] piix-sprite")).toHaveCount(1, { timeout: 15_000 });
  // the character does not cover the guide's buttons
  const art = await page.getByTestId("first-run").locator(".nx-personality").boundingBox();
  const buttons = await page.getByTestId("first-run").getByRole("button").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
  for (const b of buttons) expect(art && art.x < b.x + b.w && art.x + art.width > b.x && art.y < b.y + b.h && art.y + art.height > b.y).toBeFalsy();
  await expectNoAxeViolations(page);

  // none on approvals
  await page.goto("/approvals");
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(characters(page)).toHaveCount(0);
});

test("a creation wait shows a small friend after 600 ms, outside the form; a finished task celebrates and the sticker goes by itself; the live monitor, timeline and canvas blocks have none", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  const provider = await seedProvider(page.request, "Personality scripted");
  const agent = await seedAgent(page.request, "Friendly agent", provider.id, []);

  // creation wait: the POST is held for 2 s so the waiting state lasts
  await page.route("**/api/environments", async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 2500));
    await route.continue();
  });
  await page.goto("/environments");
  await page.getByRole("button", { name: "New environment" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New environment" });
  await dialog.getByLabel(/^Name\b/).fill("Waiting room");
  await dialog.getByLabel(/CPU cores/).fill("1");
  await dialog.getByLabel(/Memory in MB/).fill("2048");
  await expect(dialog.getByRole("button", { name: "Create and start" })).toBeEnabled({ timeout: 60_000 });
  await dialog.getByRole("button", { name: "Create and start" }).click();
  await expect(dialog.getByRole("status")).toContainText("Creating your machine…");
  await expect(dialog.locator("[data-personality='wait']")).toHaveCount(0); // not before 600 ms
  await expect(dialog.locator("[data-personality='wait']")).toHaveCount(1, { timeout: 5_000 });
  expect(await dialog.getByLabel(/^Name\b/).count()).toBe(0); // never next to a field
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await page.unroute("**/api/environments");

  // a finished task: celebrate on the canvas
  await page.goto("/map");
  await page.getByRole("button", { name: "Fit everything" }).click();
  const started = await page.request.post(`/api/agents/${agent.id}/executions`, { data: { task: "say hello" }, headers: CSRF });
  const { executionId } = (await started.json()) as { executionId: string };
  const celebration = page.locator("[data-personality^='celebrate']");
  await expect(celebration.first()).toBeAttached({ timeout: 60_000 });
  expect(await celebration.first().getAttribute("aria-hidden")).toBe("true");
  expect(await celebration.first().evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  // each sticker goes by itself within 2.5 s; a machine that started meanwhile may celebrate too, so allow for one more after the first
  await expect(celebration).toHaveCount(0, { timeout: 9_000 });

  // nothing on blocks, panels, the live monitor or its timeline
  await expect(page.locator(".react-flow__node [data-personality]")).toHaveCount(0);
  await page.goto(`/executions/${executionId}`);
  await expect(page.getByTestId("execution-status")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(characters(page)).toHaveCount(0);
  await expect(page.getByTestId("timeline")).toBeVisible();
});

test("switched off, no character exists anywhere and the layout does not move; switched on again it returns without a reload", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await resetPlatform(page.request);
  await page.goto("/agents");
  await expect(sprites(page)).toHaveCount(1, { timeout: 15_000 });
  const heightOn = await page.evaluate(() => document.documentElement.scrollHeight);
  await turnOff(page);
  expect(await page.evaluate(() => localStorage.getItem("nexus.personality"))).toBe(JSON.stringify({ enabled: false }));
  await page.getByRole("link", { name: "Agents" }).click(); // no reload: the switch took effect at once
  await expect(page.getByRole("heading", { name: "No agents yet" })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(characters(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(heightOn);
  await page.goto("/map");
  await expect(page.getByTestId("first-run")).toBeVisible();
  await expect(characters(page)).toHaveCount(0);
  await page.goto("/settings");
  await page.getByRole("switch", { name: /Characters and stickers/ }).check();
  await page.getByRole("link", { name: "Agents" }).click();
  await expect(sprites(page)).toHaveCount(1, { timeout: 15_000 });
});

test("reduced motion makes them still; a blocked personality chunk leaves plain empty states with no holes or errors", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/agents");
  await expect(sprites(page)).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator("piix-sprite").first()).toHaveAttribute("still", "");

  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.route(/\/deps\/piixpal|piixpal\.min-/, (route) => route.abort()); // the library chunk only, not our own loader module
  await page.goto("/agents");
  await expect(page.getByRole("heading", { name: "No agents yet" })).toBeVisible();
  await expect(page.getByText("Create an agent, choose its model and tools, then run a task.")).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.locator(".nx-personality")).toHaveCount(0);
  expect(errors).toEqual([]);
});
