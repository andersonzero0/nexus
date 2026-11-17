import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_WEB_PORT } from "./env.ts";

const PASSPHRASE = process.env["NEXUS_E2E_PASSPHRASE"] ?? "e2e-local-passphrase-123";
const suffix = `l${Date.now().toString(36)}`;
const CSRF = { "x-nexus-csrf": "1", origin: `http://127.0.0.1:${E2E_WEB_PORT}` };

async function signIn(page: Page): Promise<void> {
  await page.goto("/");
  const field = page.getByLabel("Passphrase");
  await field.waitFor();
  await field.fill(PASSPHRASE);
  await page.getByRole("button", { name: /continue|create|sign in|set up|start/i }).click();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).exclude("[data-live-announcer]").exclude("iframe").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help} -> ${v.nodes.map((n) => `${n.target.join(" ")} ${n.html.slice(0, 160)}`).join(" | ")}`)).toEqual([]);
}

async function addScriptedProvider(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Providers" }).click();
  await page.getByRole("button", { name: "Add provider" }).first().click();
  const add = page.getByRole("dialog", { name: "Add model provider" });
  await add.getByLabel("Provider kind").selectOption("scripted");
  await add.getByLabel("Label").fill(`Scripted ${suffix}`);
  await add.getByRole("button", { name: "Add provider" }).click();
  const row = page.getByTestId("provider-row").filter({ hasText: `Scripted ${suffix}` });
  await row.getByRole("button", { name: "Verify" }).click();
  await expect(row.getByText("valid", { exact: true })).toBeVisible();
}

/**
 * The host also runs the rest of the stack and capacity counts what is really free, so an environment an earlier spec left
 * running is reused; one is created (at the manifest minimum) only when there is none. Returns its name.
 */
async function ensureEnvironment(page: Page): Promise<string> {
  await page.getByRole("link", { name: "Environments" }).click();
  const rows = page.getByTestId("environment-row");
  await expect(rows.first().or(page.getByRole("heading", { name: "No environments yet" }))).toBeVisible();
  if ((await rows.count()) === 0) {
    await page.getByRole("button", { name: "New environment" }).first().click();
    const dlg = page.getByRole("dialog", { name: "New environment" });
    await dlg.getByLabel("Name").fill(`Lifecycle ${suffix}`);
    await dlg.getByLabel(/CPU cores/).fill("1");
    await dlg.getByLabel(/Memory in MB/).fill("2048");
    await expect(dlg.getByRole("button", { name: "Create and start" })).toBeEnabled({ timeout: 60_000 });
    await dlg.getByRole("button", { name: "Create and start" }).click();
    await expect(rows.first().getByText("running", { exact: true })).toBeVisible({ timeout: 150_000 });
  }
  const name = (await rows.first().locator("p.font-medium").innerText()).trim();
  return name;
}

// A step that cannot be performed fails in 30 s instead of waiting out the whole test timeout.
test.use({ actionTimeout: 30_000 });

const envRow = (page: Page, name: string): Locator => page.getByTestId("environment-row").filter({ hasText: name });

async function openDetails(page: Page, name: string): Promise<Locator> {
  await envRow(page, name).getByRole("button", { name: "Details" }).click();
  const detail = page.getByTestId("environment-detail");
  await expect(detail).toBeVisible();
  return detail;
}

test("V5: environment lifecycle independent of agents — details, edit, stop, start, in-use confirmation, delete, failed creation, manual resource", async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page);
  await addScriptedProvider(page);
  const name = await ensureEnvironment(page);

  // an agent exists before anything happens to the environment: it must still be there, unchanged, afterwards
  const agentName = `Lifecycle agent ${suffix}`;
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByRole("button", { name: "Create agent" }).first().click();
  const create = page.getByRole("dialog", { name: "Create agent" });
  await create.getByLabel("Name").fill(agentName);
  await create.getByLabel("Provider").selectOption({ label: `Scripted ${suffix}` });
  await expect(create.getByLabel("Model")).toBeEnabled();
  await create.getByLabel("Model").selectOption({ index: 1 });
  for (const t of [/desktop\.screenshot/, /desktop\.mouse/]) await create.getByRole("checkbox", { name: t }).check();
  await create.getByRole("button", { name: "Create agent" }).click();
  await expect(page.getByTestId("agent-row").filter({ hasText: agentName })).toBeVisible();

  // 1. details: status, parameters, exposed resources (desktop, browser, terminal, files), utilization (or an explicit "unavailable"), logs
  await page.getByRole("link", { name: "Environments" }).click();
  const detail = await openDetails(page, name);
  await expect(detail.getByText("running", { exact: true })).toBeVisible();
  await expect(detail.getByTestId("env-resource")).toHaveCount(4);
  for (const type of ["desktop", "browser", "terminal", "filesystem"]) await expect(detail.getByTestId("env-resource").filter({ hasText: `(${type})` })).toBeVisible();
  await expect(detail.getByTestId("utilization").or(detail.getByTestId("utilization-unavailable"))).toBeVisible({ timeout: 30_000 });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Show logs" }).click();
  await expect(dialog.getByTestId("env-logs").or(dialog.getByTestId("no-logs"))).toBeVisible({ timeout: 30_000 });
  await expectNoAxeViolations(page);

  // 2. edit: the new CPU/resolution are saved and announced as "applied on the next start"
  await page.getByRole("dialog").getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: `Edit ${name}` });
  await edit.getByLabel(/CPU cores/).fill("2");
  await edit.getByLabel("Resolution").selectOption("1366×768");
  await expect(edit.getByText(/take effect the next time the environment starts/)).toBeVisible();
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(edit).toBeHidden();
  await expect(detail.getByTestId("params-pending")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(envRow(page, name)).toContainText("new settings apply on next start");

  // 3. an agent can use the desktop, and it must ask first (so its task stays alive and "in use")
  const agents = (await (await page.request.get("/api/agents")).json()) as Array<{ id: string; name: string }>;
  const resources = (await (await page.request.get("/api/resources")).json()) as Array<{ id: string; type: string; originKind: string }>;
  const agentId = agents.find((a) => a.name === agentName)?.id;
  const desktopId = resources.find((r) => r.type === "desktop")?.id;
  expect(agentId && desktopId).toBeTruthy();
  const grant = await page.request.post("/api/grants", { data: { agentId, targetKind: "resource", resourceId: desktopId, capabilities: ["desktop.view", "desktop.input"] }, headers: CSRF });
  expect(grant.status(), await grant.text()).toBe(201);
  // 201 when new, 409 when an earlier spec already created the same type-wide setting
  const policy = await page.request.post("/api/approval-policies", { data: { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true }, headers: CSRF });
  expect([201, 409]).toContain(policy.status());

  // 4. stop an IDLE environment (nothing is using it): no confirmation; resources unavailable; agents untouched
  await envRow(page, name).getByRole("button", { name: "Stop" }).click();
  await expect(envRow(page, name).getByText("stopped", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("link", { name: "Resources" }).click();
  await page.getByLabel("Status").selectOption("unavailable");
  await expect(page.getByTestId("resource-row").filter({ hasText: "Desktop" }).getByText("unavailable", { exact: true })).toBeVisible();
  await expect(page.getByTestId("filter-count")).toContainText(/\d+ of \d+ resources/);
  await expectNoAxeViolations(page);
  await page.getByLabel("Status").selectOption("");
  await page.getByRole("link", { name: "Agents" }).click();
  await expect(page.getByTestId("agent-row").filter({ hasText: agentName })).toBeVisible();

  // 5. start again: the container is REPLACED with the saved parameters (real Docker), resources come back, grants are intact
  await page.getByRole("link", { name: "Environments" }).click();
  await envRow(page, name).getByRole("button", { name: "Start" }).click();
  await expect(envRow(page, name).getByText("running", { exact: true })).toBeVisible({ timeout: 150_000 });
  await expect(envRow(page, name)).toContainText("2 CPU");
  await expect(envRow(page, name)).toContainText("1366×768");
  await expect(envRow(page, name)).not.toContainText("new settings apply on next start");
  await page.getByRole("link", { name: "Resources" }).click();
  await expect(page.getByTestId("resource-row").filter({ hasText: "Desktop" }).getByText("available", { exact: true })).toBeVisible();

  // 6. a manual resource: extra terminal bound to this environment; edit and delete it
  await page.getByRole("button", { name: "Register a resource" }).first().click();
  const reg = page.getByRole("dialog", { name: "Register a resource" });
  await reg.getByLabel("Name").fill(`Extra shell ${suffix}`);
  await reg.getByLabel("Environment").selectOption({ label: name });
  await reg.getByRole("button", { name: "Register" }).click();
  await expect(reg).toBeHidden();
  const manual = page.getByTestId("resource-row").filter({ hasText: `Extra shell ${suffix}` });
  await expect(manual).toContainText("Manual");
  await expect(manual.getByText("available", { exact: true })).toBeVisible();
  await manual.getByRole("button", { name: "Edit" }).click();
  const rename = page.getByRole("dialog", { name: `Edit Extra shell ${suffix}` });
  await rename.getByLabel("Name").fill(`Build shell ${suffix}`);
  await rename.getByRole("button", { name: "Save changes" }).click();
  await expect(rename).toBeHidden();
  const renamed = page.getByTestId("resource-row").filter({ hasText: `Build shell ${suffix}` });
  await expect(renamed).toBeVisible();
  await renamed.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: `Delete Build shell ${suffix}?` }).getByRole("button", { name: "Delete resource" }).click();
  await expect(renamed).toHaveCount(0);

  // 7. a task is waiting for approval on the desktop: the environment is IN USE
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByTestId("agent-row").filter({ hasText: agentName }).getByRole("button", { name: "Run task" }).click();
  await page.getByRole("dialog").getByLabel("Task").fill("script:approval-click probe");
  await page.getByRole("dialog").getByRole("button", { name: "Run task" }).click();
  await expect(page).toHaveURL(/\/executions\/[0-9a-f-]{36}$/);
  const executionUrl = page.url();
  await expect(page.getByTestId("execution-status")).toContainText("waiting for approval", { timeout: 60_000 });

  // 8. stopping it asks first and lists the task; cancel changes nothing; confirming stops it and tells the task
  await page.getByRole("link", { name: "Environments" }).click();
  await envRow(page, name).getByRole("button", { name: "Stop" }).click();
  const stopDialog = page.getByRole("dialog", { name: "Stop this environment?" });
  await expect(stopDialog).toBeVisible();
  await expect(stopDialog.getByTestId("affected-executions")).toContainText(agentName);
  await expect(stopDialog.getByTestId("affected-executions")).toContainText("waiting for approval");
  await expectNoAxeViolations(page);
  await stopDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(envRow(page, name).getByText("running", { exact: true })).toBeVisible();
  await envRow(page, name).getByRole("button", { name: "Stop" }).click();
  await page.getByRole("dialog", { name: "Stop this environment?" }).getByRole("button", { name: "Stop anyway" }).click();
  await expect(envRow(page, name).getByText("stopped", { exact: true })).toBeVisible({ timeout: 60_000 });
  await page.goto(executionUrl);
  await expect(page.getByTestId("timeline").locator('[data-type="resource.unavailable"]').first()).toContainText("The environment was stopped", { timeout: 15_000 });
  await expect(page.getByTestId("execution-status")).toContainText("waiting for approval");

  // 9. delete: first the plain warning (agents that lose access), then — because the task is still live — the stronger one
  await page.getByRole("link", { name: "Environments" }).click();
  await openDetails(page, name);
  await expect(page.getByTestId("active-executions")).toContainText(agentName);
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  const warn = page.getByRole("dialog", { name: `Delete ${name}?` });
  await expect(warn.getByTestId("agents-losing-access")).toContainText(agentName);
  await warn.getByRole("button", { name: "Delete environment" }).click();
  const strong = page.getByRole("dialog", { name: "Delete this environment?" });
  await expect(strong.getByTestId("affected-executions")).toContainText(agentName);
  await strong.getByRole("button", { name: "Delete anyway" }).click();
  await expect(envRow(page, name)).toHaveCount(0, { timeout: 60_000 });

  // its resources are gone, the agent is not, and its access to the environment is
  await page.getByRole("link", { name: "Resources" }).click();
  await expect(page.getByTestId("resource-row").filter({ hasText: `${name} Desktop` })).toHaveCount(0);
  await page.getByRole("link", { name: "Agents" }).click();
  await expect(page.getByTestId("agent-row").filter({ hasText: agentName })).toBeVisible();
  const access = (await (await page.request.get(`/api/agents/${agentId ?? ""}/access`)).json()) as { resources: unknown[] };
  expect(access.resources).toEqual([]);
  await page.goto(executionUrl);
  await expect(page.getByTestId("timeline").locator('[data-type="resource.unavailable"]')).toHaveCount(2, { timeout: 15_000 });
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("execution-status")).toContainText("cancelled", { timeout: 30_000 });

  // 10. an environment the machine cannot host fails with the reason and registers no resources
  await page.getByRole("link", { name: "Environments" }).click();
  await page.getByRole("button", { name: "New environment" }).first().click();
  const big = page.getByRole("dialog", { name: "New environment" });
  await big.getByLabel("Name").fill(`Too big ${suffix}`);
  await big.getByLabel(/CPU cores/).fill("8");
  await big.getByLabel(/Memory in MB/).fill("16384");
  await expect(big.getByRole("button", { name: "Create and start" })).toBeEnabled({ timeout: 60_000 });
  await big.getByRole("button", { name: "Create and start" }).click();
  const failed = envRow(page, `Too big ${suffix}`);
  await expect(failed.getByText("failed", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(failed).toContainText("Not enough capacity");
  await expect(failed).toContainText("0 resources");
  await expectNoAxeViolations(page);
  await failed.getByRole("button", { name: "Details" }).click();
  await expect(page.getByTestId("status-reason")).toContainText("Not enough capacity");
  await expect(page.getByTestId("no-resources")).toContainText("None were registered");
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: `Delete Too big ${suffix}?` }).getByRole("button", { name: "Delete environment" }).click();
  await expect(failed).toHaveCount(0, { timeout: 60_000 });
});
