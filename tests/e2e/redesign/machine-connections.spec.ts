import { expect, test, type Locator, type Page } from "@playwright/test";
import { block, listJson, resetPlatform, seedAgent, seedEnvironment, seedProvider, signIn } from "./helpers.ts";

// Spec 002 US3 / US9 grant part: one bundled line per agent–machine, all-or-nothing (quickstart R3 5, FR-043, SC-013).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

interface Tool { key: string; resourceType: string | null; kind: string }
let envName = ""; let agentName = "";
const rid: Record<string, string> = {};

async function drag(page: Page, from: Locator, to: Locator): Promise<void> {
  const a = await from.boundingBox(); const b = await to.boundingBox();
  if (!a || !b) throw new Error("drag endpoints not visible");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}
const grants = (page: Page) => listJson<{ id: string; resourceId: string; capabilities: string[] }>(page.request, "/grants?active=true");
const dropOnMachine = (page: Page) => drag(page, block(page, "agent", agentName).locator('.react-flow__handle[data-handleid="agent"]'), block(page, "environment", envName).locator('.react-flow__handle[data-handleid="machine"]'));
const panelOf = (page: Page) => page.getByRole("dialog", { name: `Give ${agentName} access to ${envName}` });
const section = (panel: Locator, type: string) => panel.getByTestId("machine-section").filter({ hasText: new RegExp(`^\\s*${type}`) });

test("setup: a running machine and an agent with desktop and browser tools", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Bundle scripted");
  envName = `Bundle ${Date.now().toString(36)}`;
  await seedEnvironment(page.request, envName);
  agentName = "Bundle agent";
  const tools = (await listJson<Tool>(page.request, "/tools")).filter((t) => t.kind === "resource" && ["desktop", "browser"].includes(t.resourceType ?? "")).map((t) => t.key);
  await seedAgent(page.request, agentName, provider.id, tools);
  for (const r of await listJson<{ id: string; type: string }>(page.request, "/resources")) rid[r.type] = r.id;
  expect(rid["desktop"] && rid["browser"]).toBeTruthy();
});

test("drop on the machine: choose screen + browser ⇒ ONE line labelled with both and two grants in the access view; change; remove all; undo", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  await expect(block(page, "environment", envName)).toBeVisible();
  await page.getByRole("button", { name: "Tidy up" }).click();
  await page.waitForTimeout(600); // the fit animation must finish before pointer coordinates are read
  await dropOnMachine(page);
  const panel = panelOf(page);
  await expect(panel).toBeVisible();
  for (const t of ["Screen", "Browser", "Terminal", "Files"]) await expect(section(panel, t)).toBeVisible();
  // read-only capabilities are pre-selected; parts the agent has no tool for are listed as not available and are never granted
  await expect(section(panel, "Terminal")).toContainText("not available");
  await panel.getByRole("button", { name: "Confirm" }).click();
  const edge = page.getByTestId("edge-connection");
  await expect(edge).toHaveCount(1, { timeout: 10_000 });
  await expect(edge).toContainText("Screen:");
  await expect(edge).toContainText("Browser:");
  const both = await grants(page);
  expect(both.map((g) => g.resourceId).sort()).toEqual([rid["desktop"], rid["browser"]].sort());
  const access = (await (await page.request.get(`/api/agents/${(await listJson<{ id: string; name: string }>(page.request, "/agents")).find((a) => a.name === agentName)?.id ?? ""}/access`)).json()) as { resources: Array<{ resource: { id: string } }> };
  expect(access.resources.map((r) => r.resource.id).sort()).toEqual([rid["desktop"], rid["browser"]].sort());

  // change the browser part: add a capability
  await edge.click();
  const conn = page.getByRole("dialog", { name: new RegExp(`Access: ${agentName}`) });
  const browserMember = conn.getByTestId("connection-member").filter({ hasText: "Browser" });
  await browserMember.getByLabel("Click, type and select on pages").check();
  await conn.getByRole("button", { name: "Save changes" }).click();
  await expect(conn).toBeHidden();
  await expect.poll(async () => (await grants(page)).find((g) => g.resourceId === rid["browser"])?.capabilities.includes("browser.interact"), { timeout: 8_000 }).toBe(true);
  await expect(edge).toHaveCount(1);

  // remove all, then Undo restores both
  await edge.click();
  await page.getByRole("dialog", { name: new RegExp(`Access: ${agentName}`) }).getByRole("button", { name: "Remove all access" }).click();
  await expect(edge).toHaveCount(0);
  expect(await grants(page)).toHaveLength(0);
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(edge).toHaveCount(1, { timeout: 8_000 });
  await expect.poll(async () => (await grants(page)).length, { timeout: 10_000 }).toBe(2); // the two grants are restored one after the other
  await page.getByTestId("edge-connection").click();
  await page.getByRole("dialog", { name: new RegExp(`Access: ${agentName}`) }).getByRole("button", { name: "Remove all access" }).click();
  await expect(edge).toHaveCount(0);
});

test("a refused second grant withdraws the first: error names the resource, no line is drawn, nothing is left", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  let posts = 0;
  await page.route("**/api/grants", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    if (posts === 2) return route.fulfill({ status: 500, contentType: "application/problem+json", body: JSON.stringify({ type: "about:blank", title: "boom", status: 500, code: "INTERNAL", detail: "forced failure" }) });
    return route.continue();
  });
  await dropOnMachine(page);
  const panel = panelOf(page);
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Confirm" }).click();
  const error = panel.getByTestId("connect-error");
  await expect(error).toContainText("was not given access to");
  await expect(error).toContainText("Nothing was changed.");
  await expect(page.getByTestId("edge-connection")).toHaveCount(0);
  expect(await grants(page)).toHaveLength(0);
  await page.unroute("**/api/grants");
});

test("if the withdrawal also fails the panel says the access is still active and the line matches the server", async ({ page }) => {
  await signIn(page);
  await page.goto("/map");
  let posts = 0;
  await page.route("**/api/grants", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    if (posts === 2) return route.fulfill({ status: 500, contentType: "application/problem+json", body: JSON.stringify({ type: "about:blank", title: "boom", status: 500, code: "INTERNAL", detail: "forced failure" }) });
    return route.continue();
  });
  await page.route("**/api/grants/*", async (route) => (route.request().method() === "DELETE" ? route.fulfill({ status: 500, contentType: "application/problem+json", body: JSON.stringify({ type: "about:blank", title: "boom", status: 500, code: "INTERNAL", detail: "cannot withdraw" }) }) : route.continue()));
  await dropOnMachine(page);
  const panel = panelOf(page);
  await panel.getByRole("button", { name: "Confirm" }).click();
  const error = panel.getByTestId("connect-error");
  await expect(error).toContainText("It is still active — remove it from the line.");
  await expect(error).not.toContainText("Nothing was changed");
  await page.unroute("**/api/grants");
  await page.unroute("**/api/grants/*");
  const server = await grants(page);
  expect(server).toHaveLength(1);
  await expect(page.getByTestId("edge-connection")).toHaveCount(1, { timeout: 6_000 }); // drawn from server data: truthful
  await expect(page.getByTestId("edge-connection")).toContainText(server[0]?.resourceId === rid["desktop"] ? "Screen:" : "Browser:");
});
