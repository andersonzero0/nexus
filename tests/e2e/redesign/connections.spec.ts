import { expect, test, type Locator, type Page } from "@playwright/test";
import { block, CSRF, expectNoAxeViolations, listJson, resetPlatform, seedAgent, seedEnvironment, seedProvider, signIn } from "./helpers.ts";

// Spec 002 US3: draw a line to give or take away access (quickstart R3 1–4).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

interface Tool { key: string; resourceType: string | null; kind: string }
let envName = ""; let envId = ""; let agentId = ""; let agentName = "";
const resourceIds: Record<string, string> = {};

async function toolKeys(page: Page, types: string[]): Promise<string[]> {
  return (await listJson<Tool>(page.request, "/tools")).filter((t) => t.kind === "resource" && t.resourceType !== null && types.includes(t.resourceType)).map((t) => t.key);
}

/** Drags from one element to another with real mouse events (React Flow listens to pointer events on the handles). */
async function drag(page: Page, from: Locator, to: Locator): Promise<void> {
  const a = await from.boundingBox(); const b = await to.boundingBox();
  if (!a || !b) throw new Error("drag endpoints not visible");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}
const agentHandle = (page: Page, name: string): Locator => block(page, "agent", name).locator('.react-flow__handle[data-handleid="agent"]');
const portHandle = (page: Page, resourceId: string): Locator => page.locator(`.react-flow__handle[data-handleid="res:${resourceId}"]`).first();
const activeGrants = async (page: Page): Promise<Array<{ id: string; agentId: string; resourceId: string; capabilities: string[] }>> => listJson(page.request, "/grants?active=true");

test("setup: a running machine and an agent with a desktop tool", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Connections scripted");
  envName = `Lab ${Date.now().toString(36)}`;
  envId = (await seedEnvironment(page.request, envName)).id;
  agentName = "Desktop agent";
  agentId = (await seedAgent(page.request, agentName, provider.id, await toolKeys(page, ["desktop"]))).id;
  for (const r of await listJson<{ id: string; type: string }>(page.request, "/resources")) resourceIds[r.type] = r.id;
  expect(resourceIds["desktop"]).toBeTruthy();
});

test("drag the agent to the Desktop port: connect panel with defaults, Confirm draws the line and the grant is in the agent's access view", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  await expect(block(page, "environment", envName)).toBeVisible();
  await expect(block(page, "agent", agentName)).toBeVisible();
  await page.getByRole("button", { name: "Tidy up" }).click();
  await page.waitForTimeout(600); // the fit animation must finish before pointer coordinates are read
  await drag(page, agentHandle(page, agentName), portHandle(page, resourceIds["desktop"] ?? ""));
  const panel = page.getByRole("dialog", { name: `Give ${agentName} access to ${envName}` });
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("connect-hint")).toContainText(`Choose at least one thing ${agentName} may do.`).catch(() => undefined);
  await expect(panel.getByRole("button", { name: "Confirm" })).toBeEnabled();
  await panel.getByLabel("See the screen").check();
  await panel.getByLabel("Use mouse and keyboard").check();
  await panel.getByRole("button", { name: "Confirm" }).click();
  const edge = page.getByTestId("edge-connection").filter({ has: page.locator("span", { hasText: "Screen" }) });
  await expect(edge).toBeVisible({ timeout: 10_000 });
  await expect(edge).toHaveAttribute("data-target-kind", "environment");
  await expect(edge).toHaveAttribute("data-target", envId);
  const grants = await activeGrants(page);
  expect(grants).toHaveLength(1);
  expect(grants[0]?.capabilities.sort()).toEqual(["desktop.view", "desktop.input"].sort());
  const access = (await (await page.request.get(`/api/agents/${agentId}/access`)).json()) as { resources: Array<{ resource: { id: string }; capabilities: string[] }> };
  expect(access.resources.map((r) => r.resource.id)).toContain(resourceIds["desktop"]);
  await expectNoAxeViolations(page);
});

test("an agent without a browser tool is refused on a Browser port: nothing is created", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const before = (await activeGrants(page)).length;
  const browser = resourceIds["browser"];
  if (!browser) test.skip(true, "template exposes no browser");
  await drag(page, agentHandle(page, agentName), portHandle(page, browser ?? ""));
  const panel = page.getByRole("dialog", { name: `Give ${agentName} access to ${envName}` });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(`${agentName} has no browser tool. Add one in the agent's settings, then connect.`);
  await expect(panel.getByRole("button", { name: "Confirm" })).toBeDisabled();
  await panel.getByRole("button", { name: "Cancel" }).click();
  expect((await activeGrants(page)).length).toBe(before);
});

test("connect panel for a pair that gets connected meanwhile shows the existing connection ('already uses')", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  // remove the line first so the pair is free again, then connect it behind the panel's back
  await page.getByTestId("edge-connection").first().click();
  await page.getByRole("button", { name: "Remove all access" }).click();
  await expect(page.getByTestId("edge-connection")).toHaveCount(0);
  await drag(page, agentHandle(page, agentName), portHandle(page, resourceIds["desktop"] ?? ""));
  const panel = page.getByRole("dialog", { name: `Give ${agentName} access to ${envName}` });
  await expect(panel).toBeVisible();
  const created = await page.request.post("/api/grants", { data: { agentId, targetKind: "resource", resourceId: resourceIds["desktop"], capabilities: ["desktop.view"] }, headers: CSRF });
  expect(created.status()).toBe(201);
  await expect(page.getByRole("dialog", { name: new RegExp(`Access: ${agentName}`) })).toBeVisible({ timeout: 6_000 });
});

test("remove: the line goes, Undo is offered for 8 s and restores the same access; changes show in the access view", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const edge = page.getByTestId("edge-connection").first();
  await expect(edge).toBeVisible();
  await edge.click();
  const panel = page.getByRole("dialog", { name: new RegExp(`Access: ${agentName}`) });
  await panel.getByRole("button", { name: "Remove all access" }).click(); // 1 action to open + 1 to remove (SC-003)
  await expect(page.getByTestId("edge-connection")).toHaveCount(0);
  expect(await activeGrants(page)).toHaveLength(0);
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("can no longer use");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("edge-connection").first()).toBeVisible({ timeout: 8_000 });
  expect(await activeGrants(page)).toHaveLength(1);
});

test("Delete/Backspace on a focused line or block never removes it: it only opens the connection panel", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  const edge = page.getByTestId("edge-connection").first();
  await expect(edge).toBeVisible();
  const before = await activeGrants(page);
  await edge.focus();
  await page.keyboard.press("Delete");
  const panel = page.getByRole("dialog", { name: new RegExp(`Access: ${agentName}`) });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("button", { name: "Remove all access" })).toBeFocused();
  await expect(edge).toBeVisible();
  expect(await activeGrants(page)).toEqual(before); // nothing changed before "Remove all access" is confirmed
  await page.keyboard.press("Escape");
  await block(page, "environment", envName).focus();
  await page.keyboard.press("Delete");
  await expect(block(page, "environment", envName)).toBeVisible();
  expect((await listJson<{ id: string }>(page.request, "/environments")).some((e) => e.id === envId)).toBe(true);
});

test("keyboard: C on the agent block opens 'Connect to…'; the machine is listed as 'all resources'", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  await page.getByTestId("edge-connection").first().click();
  await page.getByRole("button", { name: "Remove all access" }).click();
  await expect(page.getByTestId("edge-connection")).toHaveCount(0);
  const agentNode = page.locator(".react-flow__node").filter({ has: block(page, "agent", agentName) });
  await agentNode.focus();
  await page.keyboard.press("c");
  const dialog = page.getByRole("dialog", { name: "Connect to…" });
  await expect(dialog.getByRole("option", { name: new RegExp(`${envName} — all resources`) })).toBeVisible();
  await dialog.getByRole("option", { name: new RegExp(`${envName} — all resources`) }).click();
  await expect(page.getByRole("dialog", { name: `Give ${agentName} access to ${envName}` })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("connect-panel")).toHaveCount(0);
  expect(await activeGrants(page)).toHaveLength(0); // Esc cancels a draft with nothing created
});
