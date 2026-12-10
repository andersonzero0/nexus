import { expect, test, type Page } from "@playwright/test";
import { block, CSRF, listJson, resetPlatform, seedAgent, seedEnvironment, seedProvider, signIn } from "./helpers.ts";

// Spec 002 US6: everything is possible without a mouse (quickstart R2–R5 by keyboard, SC-004).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000, viewport: { width: 1440, height: 1100 } });

interface Tool { key: string; resourceType: string | null; kind: string }
const envName = `Keys ${Date.now().toString(36)}`;
const agentName = "Keys agent";
let agentId = "";
let envId = "";
let desktopId = "";

const nodeOf = (page: Page, name: string) => page.locator(".react-flow__node").filter({ hasText: name }).first();
/** Focuses a block and waits until it really has focus: a block that has just appeared is not focusable until React Flow has measured it. */
async function focusNode(page: Page, name: string): Promise<void> {
  await expect(async () => {
    await nodeOf(page, name).focus();
    await expect(nodeOf(page, name)).toBeFocused({ timeout: 500 });
  }).toPass({ timeout: 15_000 });
}
const positions = (page: Page): Promise<Record<string, { x: number; y: number }>> =>
  page.evaluate(() => (JSON.parse(localStorage.getItem("nexus.workspace.v1") ?? "{}") as { blocks?: Record<string, { x: number; y: number }> }).blocks ?? {});
const viewport = async (page: Page): Promise<{ x: number; y: number; zoom: number }> => {
  await page.waitForTimeout(500);
  return page.evaluate(() => (JSON.parse(localStorage.getItem("nexus.workspace.v1") ?? "{}") as { viewport: { x: number; y: number; zoom: number } }).viewport);
};
const grants = (page: Page): Promise<Array<{ id: string }>> => listJson(page.request, "/grants?active=true");

test("setup: a machine and an agent with the desktop tool", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Keys scripted");
  envId = (await seedEnvironment(page.request, envName)).id;
  const tools = await listJson<Tool>(page.request, "/tools");
  agentId = (await seedAgent(page.request, agentName, provider.id, tools.filter((t) => t.kind === "resource" && t.resourceType === "desktop").map((t) => t.key))).id;
  desktopId = (await listJson<{ id: string; type: string }>(page.request, "/resources")).find((r) => r.type === "desktop")?.id ?? "";
  const policy = await page.request.post("/api/approval-policies", { data: { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true }, headers: CSRF });
  expect([200, 201, 409]).toContain(policy.status());
});

test("create an agent and a note without the mouse: Shift+A, choose Agent, name it, Enter; N makes a note", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const menu = page.getByRole("menu", { name: "Create" });
  await expect(page.getByRole("toolbar", { name: "Canvas tools" })).toBeVisible();
  await expect(async () => { // the page may still be settling (live connection): press again until the menu opens
    await page.locator("body").press("Shift+A");
    await expect(menu).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.keyboard.press("Enter"); // the first entry (Agent) has focus
  const form = page.getByTestId("quick-create").getByRole("form", { name: "New agent" });
  await expect(form).toBeVisible();
  await form.getByLabel(/^Name\b/).fill("Keyboard agent");
  await page.keyboard.press("Enter");
  await expect(block(page, "agent", "Keyboard agent")).toBeVisible({ timeout: 15_000 });
  await page.locator("body").press("n");
  await expect(page.getByRole("textbox", { name: "Note text" })).toBeFocused();
  await page.keyboard.type("made by keyboard");
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("annotation-note")).toContainText("made by keyboard");
  const created = await listJson<{ id: string; name: string }>(page.request, "/agents");
  await page.request.delete(`/api/agents/${created.find((a) => a.name === "Keyboard agent")?.id ?? ""}?deleteHistory=true`, { headers: CSRF });
});

test("Tab goes toolbar → blocks and on to the rest of the page; it never traps", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  await page.getByRole("button", { name: "Fit everything" }).click();
  await expect(block(page, "agent", agentName)).toBeVisible();
  await page.getByRole("button", { name: "New…" }).focus();
  const seen: string[] = [];
  for (let i = 0; i < 160; i++) {
    await page.keyboard.press("Tab");
    seen.push(await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return "none";
      if (el.closest(".react-flow__node")) return "block";
      if (el.closest(".react-flow__edge, [data-testid='edge-connection']")) return "edge";
      if (el.closest("[role='toolbar']")) return "toolbar";
      if (el.closest("nav")) return "nav";
      return el.tagName.toLowerCase();
    }));
  }
  const firstBlock = seen.indexOf("block");
  expect(firstBlock, "focus reaches a block").toBeGreaterThanOrEqual(0);
  expect(seen.slice(0, firstBlock).filter((s) => s === "toolbar").length, "toolbar controls come before blocks").toBeGreaterThan(0);
  expect(new Set(seen).size, "focus moves through more than one kind of thing, so it is not trapped").toBeGreaterThan(2);
  expect(seen.slice(firstBlock).some((s) => s !== "block" && s !== "edge"), "focus leaves the canvas after the last block").toBe(true);
  await expect(page.getByRole("button", { name: "Outline" })).toBeVisible(); // the outline toggle is a toolbar control reachable by Tab
});

test("arrow keys move a focused block 10 px (Shift: 50 px) and announce where it is; Esc is not needed", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const node = nodeOf(page, agentName);
  await expect(node).toBeVisible();
  await page.waitForTimeout(700); // a first layout is saved 300 ms after it is made
  await focusNode(page, agentName);
  const id = (await node.getAttribute("data-id")) ?? "";
  const before = (await positions(page))[id];
  if (!before) throw new Error("no stored position");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await page.waitForTimeout(500);
  const after = (await positions(page))[id];
  expect(after).toEqual({ x: before.x + 10, y: before.y + 50 });
  await expect(page.locator("[data-live-announcer='polite']")).toContainText(`${agentName} moved`, { timeout: 5_000 });
  expect(await listJson<unknown>(page.request, "/agents")).toHaveLength(1); // moving changes nothing in the system
});

test("keyboard-only connect and disconnect: C, choose the machine, Confirm; then Delete on the line and Enter removes it (two key actions)", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  await expect(page.getByTestId("workspace-stale")).toBeHidden({ timeout: 30_000 }); // connecting is paused while the workspace is out of date
  await expect(page.getByRole("status", { name: "Connection" })).toContainText("online");
  const combo = page.getByRole("dialog", { name: "Connect to…" });
  // Connecting is paused (and announced) while the live connection is re-syncing, which the dev proxy does now and then: press again until it opens
  await expect(async () => {
    await focusNode(page, agentName);
    await page.keyboard.press("c");
    await expect(combo).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await combo.getByRole("option", { name: new RegExp(`${envName} — all resources`) }).focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: `Give ${agentName} access to ${envName}` });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Confirm" }).focus();
  await page.keyboard.press("Enter");
  const edge = page.getByTestId("edge-connection").first();
  await expect(edge).toBeVisible({ timeout: 15_000 });
  expect((await grants(page)).length).toBeGreaterThan(0);

  await edge.focus();
  await page.keyboard.press("Delete"); // action 1: opens the panel with "Remove all access" focused
  const access = page.getByRole("dialog", { name: new RegExp(`Access: ${agentName}`) });
  await expect(access.getByRole("button", { name: "Remove all access" })).toBeFocused();
  expect((await grants(page)).length).toBeGreaterThan(0); // nothing removed yet
  await page.keyboard.press("Enter"); // action 2
  await expect(page.getByTestId("edge-connection")).toHaveCount(0);
  expect(await grants(page)).toHaveLength(0);
});

test("O opens the machine panel, Esc closes it and focus returns to the block; Delete/Backspace on a block only opens its confirmation", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const node = nodeOf(page, envName);
  await focusNode(page, envName);
  await page.keyboard.press("o");
  const panel = page.getByRole("complementary", { name: `Machine: ${envName}` });
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(node).toBeFocused();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("dialog", { name: new RegExp(`Delete ${envName}`) })).toBeVisible();
  expect((await listJson<{ id: string }>(page.request, "/environments")).some((e) => e.id === envId)).toBe(true);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Backspace");
  expect((await listJson<{ id: string }>(page.request, "/environments")).some((e) => e.id === envId)).toBe(true);
});

test("A opens the approval waiting on a focused block; the pin and the card are reachable and decidable by keyboard", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.request.post("/api/grants", { data: { agentId, targetKind: "resource", resourceId: desktopId, capabilities: ["desktop.view", "desktop.input"] }, headers: CSRF });
  await page.goto("/map");
  await page.getByRole("button", { name: "Fit everything" }).click();
  const started = await page.request.post(`/api/agents/${agentId}/executions`, { data: { task: "script:approval-click probe" }, headers: CSRF });
  expect(started.ok(), await started.text()).toBe(true);
  const agent = block(page, "agent", agentName);
  await expect(agent.getByTestId("approval-pin")).toBeVisible({ timeout: 90_000 });
  await focusNode(page, agentName);
  await page.keyboard.press("a");
  const popover = page.getByRole("dialog", { name: /Approval needed: desktop\.mouse/ });
  await expect(popover).toBeVisible();
  await popover.getByRole("button", { name: "Approve" }).focus();
  await page.keyboard.press("Enter");
  await expect(agent.getByTestId("approval-pin")).toBeHidden({ timeout: 15_000 });
  await page.keyboard.press("Escape");
});

test("Ctrl+K, Shift+1, Shift+T, + / - / 0, Shift+A, N-less keys and ? work from the keyboard alone", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  await page.getByTestId("workspace-canvas").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: /Search|Command|Jump/i }).or(page.getByRole("combobox")).first()).toBeVisible();
  await page.keyboard.press("Escape");

  const z0 = (await viewport(page)).zoom;
  await page.locator("body").press("+");
  expect((await viewport(page)).zoom).toBeGreaterThan(z0);
  await page.locator("body").press("-");
  await page.locator("body").press("-");
  expect((await viewport(page)).zoom).toBeLessThan(z0);
  await page.locator("body").press("0");
  expect((await viewport(page)).zoom).toBeCloseTo(1, 1);
  await page.locator("body").press("Shift+Digit1");
  const fitted = await viewport(page);
  expect(fitted.zoom).toBeGreaterThan(0);

  const before = JSON.stringify(await positions(page));
  await nodeOf(page, agentName).press("ArrowLeft");
  await page.waitForTimeout(500);
  expect(JSON.stringify(await positions(page))).not.toBe(before); // moved by hand
  await page.locator("body").press("Shift+T"); // tidy up puts everything back in the automatic layout
  await page.waitForTimeout(700);
  expect(JSON.stringify(await positions(page))).toBe(before);

  await page.locator("body").press("Shift+A");
  await expect(page.getByRole("menu", { name: "Create" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.locator("body").press("Shift+Slash"); // "?" on a US layout
  const help = page.getByRole("dialog", { name: "Keyboard help" });
  await expect(help).toBeVisible();
  await expect(help.getByTestId("keyboard-help")).toContainText("Ctrl/⌘ + K");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();

  await page.keyboard.press("Control+Shift+O");
  await expect(page.getByTestId("workspace-outline")).toBeVisible();
  await page.keyboard.press("Control+Shift+O");
  await expect(page.getByTestId("workspace-outline")).toBeHidden();
});

test("ABNT2 key events: Shift+Digit1 producing '!' fits the view and '?' from the IntlRo key opens the help", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  await page.locator("body").press("-");
  await page.locator("body").press("-");
  await page.locator("body").press("-");
  const before = await viewport(page);
  await page.evaluate(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "!", code: "Digit1", shiftKey: true, bubbles: true }));
  });
  await page.waitForTimeout(800);
  const after = await viewport(page);
  expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));
  await page.evaluate(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "?", code: "IntlRo", shiftKey: true, bubbles: true }));
  });
  await expect(page.getByRole("dialog", { name: "Keyboard help" })).toBeVisible();
  await page.keyboard.press("Escape");
  // typing a letter shortcut inside an input does nothing
  await page.getByRole("button", { name: "Models" }).click();
  await page.getByRole("button", { name: "Add a model connection" }).click();
  const label = page.getByRole("dialog", { name: "Add model provider" }).getByLabel("Label");
  await label.fill("");
  await label.pressSequentially("hcnoa?+-0");
  await expect(label).toHaveValue("hcnoa?+-0");
  await expect(page.getByRole("dialog", { name: "Keyboard help" })).toHaveCount(0);
});
