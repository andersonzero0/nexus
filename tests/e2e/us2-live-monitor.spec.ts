import { createRequire } from "node:module";
import { resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_ENV } from "./env.ts";

const PASSPHRASE = process.env["NEXUS_E2E_PASSPHRASE"] ?? "e2e-local-passphrase-123";
const suffix = Date.now().toString(36);

async function signIn(page: Page): Promise<void> {
  await page.goto("/");
  const field = page.getByLabel("Passphrase");
  await field.waitFor();
  await field.fill(PASSPHRASE);
  await page.getByRole("button", { name: /continue|create|sign in|set up|start/i }).click();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
}

/** The stream is vendor content in an iframe; the product's own markup is what is checked. */
async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).exclude("[data-live-announcer]").exclude("iframe").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help} -> ${v.nodes.map((n) => `${n.target.join(" ")} ${n.html.slice(0, 160)}`).join(" | ")}`)).toEqual([]);
}

/** US3's grants API does not exist yet, so the grant is written the way the testkit fixtures do (direct insert, E2E database only). */
async function grantDesktopAndBrowser(agentId: string, desktopId: string, browserId: string): Promise<void> {
  interface PgClient { connect(): Promise<void>; query(sql: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>; end(): Promise<void> }
  const { Client } = createRequire(resolve(process.cwd(), "apps/control-plane/package.json"))("pg") as { Client: new (o: { connectionString?: string }) => PgClient };
  const db = new Client({ connectionString: E2E_ENV["DATABASE_URL"] });
  await db.connect();
  try {
    const owner = (await db.query("SELECT owner_id FROM nexus.resources WHERE id = $1", [desktopId])).rows[0]?.["owner_id"];
    expect(owner).toBeTruthy();
    for (const [resourceId, caps] of [[desktopId, ["desktop.view", "desktop.input"]], [browserId, ["browser.navigate", "browser.read", "browser.interact"]]] as const) {
      await db.query(
        `INSERT INTO nexus.permission_grants (id, owner_id, agent_id, target_kind, resource_id, capabilities, restrictions) VALUES (gen_random_uuid(), $1, $2, 'resource', $3, $4::jsonb, '{}'::jsonb)`,
        [owner, agentId, resourceId, JSON.stringify(caps)],
      );
    }
  } finally {
    await db.end();
  }
}

async function createAgent(page: Page, name: string, tools: RegExp[]): Promise<Locator> {
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByRole("button", { name: "Create agent" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Create agent" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Provider").selectOption({ label: `Scripted ${suffix}` });
  await expect(dialog.getByLabel("Model")).toBeEnabled();
  await dialog.getByLabel("Model").selectOption({ index: 1 });
  for (const t of tools) await dialog.getByRole("checkbox", { name: t }).check();
  await dialog.getByRole("button", { name: "Create agent" }).click();
  const row = page.getByTestId("agent-row").filter({ hasText: name });
  await expect(row).toBeVisible();
  return row;
}

async function runTask(page: Page, agentRow: Locator, task: string): Promise<void> {
  await agentRow.getByRole("button", { name: "Run task" }).click();
  await page.getByRole("dialog").getByLabel("Task").fill(task);
  await page.getByRole("dialog").getByRole("button", { name: "Run task" }).click();
  await expect(page).toHaveURL(/\/executions\/[0-9a-f-]{36}$/);
}

test("V2: environment → desktop run → live monitor, correlation, fallback, timeline-only", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page);

  // provider
  await page.getByRole("link", { name: "Providers" }).click();
  await page.getByRole("button", { name: "Add provider" }).first().click();
  const add = page.getByRole("dialog", { name: "Add model provider" });
  await add.getByLabel("Provider kind").selectOption("scripted");
  await add.getByLabel("Label").fill(`Scripted ${suffix}`);
  await add.getByRole("button", { name: "Add provider" }).click();
  const providerRow = page.getByTestId("provider-row").filter({ hasText: `Scripted ${suffix}` });
  await providerRow.getByRole("button", { name: "Verify" }).click();
  await expect(providerRow.getByText("valid", { exact: true })).toBeVisible();

  // environment: created from the UI, started for real
  await page.getByRole("link", { name: "Environments" }).click();
  await expect(page.getByRole("heading", { name: "No environments yet" })).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "New environment" }).first().click();
  const envDialog = page.getByRole("dialog", { name: "New environment" });
  await envDialog.getByLabel("Name").fill(`Desk ${suffix}`);
  // manifest minimum: the host also runs the rest of the stack, and capacity counts what is actually free
  await envDialog.getByLabel(/CPU cores/).fill("1");
  await envDialog.getByLabel(/Memory in MB/).fill("2048");
  await expect(envDialog.getByRole("button", { name: "Create and start" })).toBeEnabled({ timeout: 60_000 });
  await envDialog.getByRole("button", { name: "Create and start" }).click();
  const envRow = page.getByTestId("environment-row").filter({ hasText: `Desk ${suffix}` });
  await expect(envRow.getByText("running", { exact: true })).toBeVisible({ timeout: 150_000 });

  // its desktop and browser appear as resources
  await page.getByRole("link", { name: "Resources" }).click();
  const desktop = page.getByTestId("resource-row").filter({ hasText: "Desktop" });
  const browser = page.getByTestId("resource-row").filter({ hasText: "Browser" });
  await expect(desktop.getByText("available", { exact: true })).toBeVisible();
  await expect(browser.getByText("available", { exact: true })).toBeVisible();
  await expectNoAxeViolations(page);

  // agents: one that can use the desktop, one that cannot
  const visualAgent = await createAgent(page, `Visual ${suffix}`, [/desktop\.screenshot/, /desktop\.mouse/, /desktop\.keyboard/]);
  const plainAgent = await createAgent(page, `Plain ${suffix}`, [/clock\.now/]);
  const agents = (await (await page.request.get("/api/agents")).json()) as Array<{ id: string; name: string }>;
  const resources = (await (await page.request.get("/api/resources")).json()) as Array<{ id: string; type: string }>;
  const agentId = agents.find((a) => a.name === `Visual ${suffix}`)?.id;
  const desktopId = resources.find((r) => r.type === "desktop")?.id;
  const browserId = resources.find((r) => r.type === "browser")?.id;
  expect(agentId && desktopId && browserId).toBeTruthy();
  await grantDesktopAndBrowser(agentId as string, desktopId as string, browserId as string);

  // 1. a desktop run: split layout, In use label, live view, captures correlated with the timeline
  await runTask(page, visualAgent, "script:desktop-demo drive the desktop");
  const monitor = page.getByTestId("monitor");
  await expect(monitor).toHaveAttribute("data-layout", "split", { timeout: 30_000 });
  await expect(page.getByTestId("in-use")).toContainText("In use: Desktop", { timeout: 60_000 });
  await expect(page.getByTestId("live-view")).toBeVisible();
  await expectNoAxeViolations(page);
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 90_000 });
  const timeline = page.getByTestId("timeline");
  await expect(timeline.locator('[data-type="tool.succeeded"]').first()).toBeVisible();

  const strip = page.getByTestId("capture-strip").getByRole("button");
  await expect.poll(() => strip.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  // capture → timeline
  await strip.first().click();
  const firstId = await page.getByTestId("capture-view").getAttribute("data-capture-id");
  await expect(timeline.locator('li[data-highlighted="true"]').first()).toBeVisible();
  await strip.last().click();
  const lastId = await page.getByTestId("capture-view").getAttribute("data-capture-id");
  expect(lastId).not.toBe(firstId);
  // timeline → capture
  await timeline.locator('li[data-type="tool.requested"] button').first().click();
  await expect(page.getByTestId("capture-view")).toHaveAttribute("data-capture-id", firstId ?? "");
  await expect(page.getByTestId("capture-strip").locator(`button[data-capture-id="${firstId ?? ""}"]`)).toHaveAttribute("aria-pressed", "true");
  await expectNoAxeViolations(page);

  // 2. live view unavailable → screenshot fallback within 5 s, still correlated
  await page.route("**/api/environments/*/stream/status", (route) => route.fulfill({ json: { connected: false } }));
  await page.getByRole("link", { name: "Agents" }).click();
  await runTask(page, visualAgent, "script:desktop-hold watch me");
  await expect(page.getByTestId("live-view")).toBeVisible({ timeout: 30_000 });
  const shownAt = Date.now();
  await expect(page.getByTestId("live-phase")).toHaveText("Live view unavailable — showing screenshots", { timeout: 5_000 });
  expect(Date.now() - shownAt).toBeLessThan(5_000);
  await expect(page.getByTestId("screenshot-fallback")).toBeVisible({ timeout: 10_000 });
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("execution-status")).toContainText("cancelled", { timeout: 15_000 });
  await page.unroute("**/api/environments/*/stream/status");

  // 3. an execution that used no visual resource: timeline only, no visual pane at all
  await page.getByRole("link", { name: "Agents" }).click();
  await runTask(page, plainAgent, "script:clock-and-calculator what time is it");
  await expect(page.getByTestId("monitor")).toHaveAttribute("data-layout", "timeline-only", { timeout: 30_000 });
  await expect(page.locator('[data-pane="visual"]')).toHaveCount(0);
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 30_000 });
  await expectNoAxeViolations(page);
});
