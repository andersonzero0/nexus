import { expect, test, type Page } from "@playwright/test";
import { block, clearWorkspace, expectNoAxeViolations, listJson, resetPlatform, seedAgent, seedProvider, setTheme, signIn, CSRF } from "./helpers.ts";
import { goTo } from "../nav.ts";

// Spec 002 US2: see and arrange everything on an infinite canvas (quickstart R2).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

const positions = (page: Page): Promise<Record<string, { x: number; y: number }>> =>
  page.evaluate(() => (JSON.parse(localStorage.getItem("nexus.workspace.v1") ?? "{}") as { blocks?: Record<string, { x: number; y: number }> }).blocks ?? {});
const viewportOf = (page: Page): Promise<{ x: number; y: number; zoom: number }> =>
  page.evaluate(() => (JSON.parse(localStorage.getItem("nexus.workspace.v1") ?? "{}") as { viewport: { x: number; y: number; zoom: number } }).viewport);
const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

async function noOverlap(page: Page): Promise<void> {
  const rects = await page.locator("[data-testid^='block-']").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }));
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(overlap(rects[i] as never, rects[j] as never), `blocks ${String(i)} and ${String(j)} overlap`).toBe(false);
}

test("first run: empty workspace shows the guide; creating an agent and a machine from the canvas places blocks without overlap and lists them on their pages", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Canvas scripted");
  await clearWorkspace(page);
  await page.goto("/map");
  await expect(page.getByTestId("first-run")).toBeVisible();
  await expect(page.getByRole("region", { name: "Get started" })).toBeVisible();

  // agent from the create menu
  await page.getByRole("button", { name: "New…" }).click();
  await page.getByRole("menu", { name: "Create" }).getByRole("menuitem", { name: /Agent/ }).click();
  await page.getByTestId("quick-create").getByRole("button", { name: "Advanced…" }).click();
  const dialog = page.getByRole("dialog", { name: "Create agent" });
  await dialog.getByLabel(/^Name\b/).fill("Canvas agent");
  await dialog.getByLabel("Provider").selectOption({ label: "Canvas scripted" });
  await expect(dialog.getByLabel("Model")).toBeEnabled();
  await dialog.getByLabel("Model").selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Create agent" }).click();
  await expect(block(page, "agent", "Canvas agent")).toBeVisible();
  await expect(page.getByTestId("first-run")).toBeHidden();

  // machine from the create menu
  await page.getByRole("button", { name: "New…" }).click();
  await page.getByRole("menu", { name: "Create" }).getByRole("menuitem", { name: /Machine/ }).click();
  await page.getByTestId("quick-create").getByRole("button", { name: "Advanced…" }).click();
  const env = page.getByRole("dialog", { name: "New environment" });
  await env.getByLabel(/^Name\b/).fill("Canvas machine");
  await env.getByLabel(/CPU cores/).fill("1");
  await env.getByLabel(/Memory in MB/).fill("2048");
  await expect(env.getByRole("button", { name: "Create and start" })).toBeEnabled({ timeout: 60_000 });
  await env.getByRole("button", { name: "Create and start" }).click();
  await expect(block(page, "environment", "Canvas machine")).toBeVisible();
  await noOverlap(page);
  void provider;

  await page.getByRole("link", { name: "Agents" }).click();
  await expect(page.getByTestId("agent-row").filter({ hasText: "Canvas agent" })).toBeVisible();
  await goTo(page, "Environments");
  await expect(page.getByTestId("environment-row").filter({ hasText: "Canvas machine" })).toBeVisible();
});

test("agent block shows name, model, effort; machine block shows system, CPU, memory", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const agent = block(page, "agent", "Canvas agent");
  await expect(agent).toContainText("Model");
  await expect(agent).toContainText("Effort");
  const machine = block(page, "environment", "Canvas machine");
  await expect(machine).toContainText("System");
  await expect(machine).toContainText("CPU");
  await expect(machine).toContainText("Memory");
});

test("drag, pan and zoom persist across a reload", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const agent = block(page, "agent", "Canvas agent");
  await expect(agent).toBeVisible();
  const box = await agent.boundingBox();
  if (!box) throw new Error("no box");
  await page.mouse.move(box.x + 60, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 130, { steps: 8 });
  await page.mouse.up();
  const pane = page.locator(".react-flow__pane");
  const pb = await pane.boundingBox();
  if (!pb) throw new Error("no pane");
  await page.mouse.move(pb.x + 40, pb.y + pb.height - 40);
  await page.mouse.down();
  await page.mouse.move(pb.x + 90, pb.y + pb.height - 70, { steps: 5 });
  await page.mouse.up();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(700); // debounce + flush
  const before = { p: await positions(page), v: await viewportOf(page) };
  expect(Object.keys(before.p).length).toBeGreaterThanOrEqual(2);
  await page.reload();
  await expect(block(page, "agent", "Canvas agent")).toBeVisible();
  expect(await positions(page)).toEqual(before.p);
  const after = await viewportOf(page);
  expect(after.zoom).toBeCloseTo(before.v.zoom, 2);
});

test("search jumps to a block; fit everything and tidy up work", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  await expect(block(page, "agent", "Canvas agent")).toBeVisible();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search the workspace" });
  await dialog.getByRole("combobox").fill("canvas mach");
  await dialog.getByRole("option", { name: /^Canvas machine/ }).click();
  await expect(page.locator(".nx-highlight").first()).toBeVisible();
  await page.getByRole("button", { name: "Fit everything" }).click();
  await page.getByRole("button", { name: "Tidy up" }).click();
  await expect(block(page, "agent", "Canvas agent")).toBeVisible();
  await noOverlap(page);
});

test("a new browser context gets a non-overlapping automatic layout", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page);
  await page.goto("/map");
  await expect(page.getByTestId("workspace-canvas")).toBeVisible();
  await expect(block(page, "agent", "Canvas agent")).toBeVisible();
  await expect(block(page, "environment", "Canvas machine")).toBeVisible();
  await noOverlap(page);
  await context.close();
});

test("an agent created through the API in another tab appears within 2 s, without overlap", async ({ page, context }) => {
  await signIn(page);
  await page.goto("/map");
  await expect(block(page, "agent", "Canvas agent")).toBeVisible();
  const providers = await listJson<{ id: string }>(page.request, "/providers");
  const other = await context.newPage();
  await other.goto("/agents");
  const started = Date.now();
  await seedAgent(other.request, "Late agent", providers[0]?.id ?? "");
  await expect(block(page, "agent", "Late agent")).toBeVisible({ timeout: 2_500 });
  expect(Date.now() - started).toBeLessThan(2_600);
  await noOverlap(page);
  await other.close();
});

test("deleting from a block menu removes the block (confirmed by the server, not optimistic)", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const late = block(page, "agent", "Late agent");
  await expect(late).toBeVisible();
  await late.getByRole("button", { name: "Actions for Late agent" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const dialog = page.getByRole("dialog", { name: /Delete “Late agent”/ });
  await dialog.getByRole("button", { name: "Delete agent, keep history" }).click();
  await expect(late).toBeHidden();
  await page.getByRole("link", { name: "Agents" }).click();
  await expect(page.getByTestId("agent-row").filter({ hasText: "Late agent" })).toHaveCount(0);
});

test("keyboard: Delete on a focused block never removes it", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const wrapper = page.locator(".react-flow__node").filter({ hasText: "Canvas agent" });
  await wrapper.focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Backspace");
  await expect(block(page, "agent", "Canvas agent")).toBeVisible();
  expect((await listJson<{ name: string }>(page.request, "/agents")).some((a) => a.name === "Canvas agent")).toBe(true);
  void CSRF;
});

test("small screen: touch viewport renders the canvas and keeps list pages reachable", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  await signIn(page);
  await page.goto("/map");
  await expect(page.getByTestId("workspace-canvas")).toBeVisible();
  await expect(block(page, "agent", "Canvas agent")).toBeVisible();
  await block(page, "agent", "Canvas agent").tap();
  // below 768 px the places live in the navigation drawer
  await page.getByRole("button", { name: "Open navigation" }).tap();
  await expect(page.getByRole("dialog", { name: "Navigation" }).getByRole("link", { name: "Agents" })).toBeVisible();
  await context.close();
});

for (const theme of ["light", "dark"] as const) {
  test(`the workspace is axe-clean in ${theme}`, async ({ page }) => {
    await signIn(page);
    await setTheme(page, theme);
    await page.goto("/map");
    await expect(block(page, "agent", "Canvas agent")).toBeVisible();
    await expectNoAxeViolations(page);
  });
}

test("right-click on the empty canvas opens the create menu, and the minimap and zoom controls follow the dark theme", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  await setTheme(page, "dark");
  const canvas = await page.getByTestId("workspace-canvas").boundingBox();
  if (!canvas) throw new Error("no canvas");
  // a point that really is empty pane (a block there would get its own behaviour)
  let spot = { x: canvas.x + canvas.width * 0.5, y: canvas.y + canvas.height * 0.5 };
  for (const [fx, fy] of [[0.8, 0.3], [0.5, 0.2], [0.2, 0.8], [0.6, 0.6], [0.9, 0.1]] as const) {
    const p = { x: canvas.x + canvas.width * fx, y: canvas.y + canvas.height * fy };
    if (await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains("react-flow__pane") ?? false, p)) {
      spot = p;
      break;
    }
  }
  await page.mouse.click(spot.x, spot.y, { button: "right" });
  await expect(page.getByRole("menu", { name: "Create" })).toBeVisible();
  await page.mouse.click(canvas.x + 30, canvas.y + canvas.height - 120); // a click on the canvas pane closes it (the pane stops pointer events from bubbling)
  await expect(page.getByRole("menu", { name: "Create" })).toBeHidden();
  await page.mouse.click(spot.x, spot.y, { button: "right" });
  await expect(page.getByRole("menu", { name: "Create" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Create" })).toBeHidden();
  // brightness of the painted background, whatever colour syntax the browser reports (oklch, color(), rgb)
  const brightness = async (sel: string): Promise<number> =>
    page.locator(sel).first().evaluate((el) => {
      const c = document.createElement("canvas");
      c.width = c.height = 1;
      const ctx = c.getContext("2d");
      if (!ctx) return 255;
      ctx.fillStyle = "#fff";
      ctx.fillStyle = getComputedStyle(el).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      const [r = 255, g = 255, b = 255] = ctx.getImageData(0, 0, 1, 1).data;
      return (r + g + b) / 3;
    });
  expect(await brightness(".react-flow__minimap")).toBeLessThan(90);
  expect(await brightness(".react-flow__controls-button")).toBeLessThan(90);
});
