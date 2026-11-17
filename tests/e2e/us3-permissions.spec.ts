import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_WEB_PORT } from "./env.ts";

const PASSPHRASE = process.env["NEXUS_E2E_PASSPHRASE"] ?? "e2e-local-passphrase-123";
const suffix = `p${Date.now().toString(36)}`;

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

/** A running desktop environment must exist; earlier specs may have created one, otherwise this creates it. */
async function ensureDesktop(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Resources" }).click();
  const desktop = page.getByTestId("resource-row").filter({ hasText: "desktop ·" }).first();
  if (await desktop.isVisible({ timeout: 3_000 }).catch(() => false)) return;
  await page.getByRole("link", { name: "Environments" }).click();
  await page.getByRole("button", { name: "New environment" }).first().click();
  const dlg = page.getByRole("dialog", { name: "New environment" });
  await dlg.getByLabel("Name").fill(`Perm ${suffix}`);
  await dlg.getByLabel(/CPU cores/).fill("1");
  await dlg.getByLabel(/Memory in MB/).fill("2048");
  await expect(dlg.getByRole("button", { name: "Create and start" })).toBeEnabled({ timeout: 60_000 });
  await dlg.getByRole("button", { name: "Create and start" }).click();
  await expect(page.getByTestId("environment-row").filter({ hasText: `Perm ${suffix}` }).getByText("running", { exact: true })).toBeVisible({ timeout: 150_000 });
  await page.getByRole("link", { name: "Resources" }).click();
  await expect(page.getByTestId("resource-row").filter({ hasText: "desktop ·" }).first().getByText("available", { exact: true })).toBeVisible();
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

async function openAccess(page: Page, agentName: string): Promise<Locator> {
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByTestId("agent-row").filter({ hasText: agentName }).getByRole("button", { name: "Access" }).click();
  const dialog = page.getByRole("dialog", { name: `What “${agentName}” can access` });
  await expect(dialog.getByTestId("access-view")).toBeVisible();
  return dialog;
}

/** Grants `capabilities` (by their visible label) on the desktop through the UI. */
async function grantDesktop(page: Page, access: Locator, labels: RegExp[]): Promise<void> {
  await access.getByRole("button", { name: "Give access to a resource" }).click();
  const grant = page.getByRole("dialog", { name: "Give an agent access" });
  const value = await grant.getByLabel("Resource").locator("option", { hasText: "(desktop)" }).first().getAttribute("value");
  await grant.getByLabel("Resource").selectOption(value ?? "");
  await expect(grant.getByRole("checkbox", { name: /See the screen/ })).toBeVisible();
  // nothing is ticked by default: default deny
  for (const box of await grant.getByRole("checkbox").all()) await expect(box).not.toBeChecked();
  await expectNoAxeViolations(page);
  for (const l of labels) await grant.getByRole("checkbox", { name: l }).check();
  await grant.getByRole("button", { name: "Grant access" }).click();
  await expect(grant).toBeHidden();
}

async function runScript(page: Page, agentName: string, script: string): Promise<string> {
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByTestId("agent-row").filter({ hasText: agentName }).getByRole("button", { name: "Run task" }).click();
  await page.getByRole("dialog").getByLabel("Task").fill(`script:${script} probe`);
  await page.getByRole("dialog").getByRole("button", { name: "Run task" }).click();
  await expect(page).toHaveURL(/\/executions\/[0-9a-f-]{36}$/);
  return page.url();
}

test("V3: grant, denied write, revoke mid-run, resource and agent access views", async ({ page }) => {
  test.setTimeout(480_000);
  await signIn(page);
  await addScriptedProvider(page);
  await ensureDesktop(page);

  const name = `Probe ${suffix}`;
  await createAgent(page, name, [/desktop\.screenshot/, /desktop\.mouse/]);

  // a brand-new agent can reach nothing (default deny), and the access view says so plainly
  let access = await openAccess(page, name);
  await expect(access.getByTestId("no-resources")).toContainText("No resource access");
  await expect(access.getByRole("alert")).toContainText("desktop.screenshot");
  await expectNoAxeViolations(page);

  // 1. grant read AND write through the UI; the agent view lists them with read/write distinguished
  await grantDesktop(page, access, [/See the screen/, /Use mouse and keyboard/]);
  const granted = access.getByTestId("access-resource").first();
  await expect(granted).toContainText("See the screen · read only");
  await expect(granted).toContainText("Use mouse and keyboard · changes things");
  await expect(granted).toContainText("Usable tools: desktop.mouse, desktop.screenshot");
  const globalTools = access.getByRole("group", { name: "Works anywhere" });
  await expect(globalTools).toHaveCount(0); // this agent has no global tools; resource tools are listed apart
  await expect(access.getByRole("group", { name: "Needs a grant on a resource" })).toContainText("desktop.mouse");
  await expectNoAxeViolations(page);
  await access.getByRole("button", { name: "Close" }).click();

  // the resource's own view lists the same relationship
  await page.getByRole("link", { name: "Resources" }).click();
  await page.getByTestId("resource-row").filter({ hasText: "desktop ·" }).first().getByRole("button", { name: "Access" }).click();
  const resourceView = page.getByRole("dialog").filter({ has: page.getByTestId("resource-detail") });
  const agentRow = resourceView.getByTestId("resource-agent").filter({ hasText: name });
  await expect(agentRow).toContainText("Use mouse and keyboard · changes things");
  await expectNoAxeViolations(page);
  await resourceView.getByRole("button", { name: "Close" }).click();

  // 2. run, narrow to read-only WHILE it runs: the write attempt is rejected and shown in the timeline
  const first = await runScript(page, name, "permissions-probe");
  await page.getByRole("link", { name: "Agents" }).click();
  access = await openAccess(page, name);
  await access.getByTestId("access-resource").first().getByRole("button", { name: "Change" }).click();
  const change = page.getByRole("dialog", { name: "Change access" });
  await change.getByRole("checkbox", { name: /Use mouse and keyboard/ }).uncheck();
  await change.getByRole("button", { name: "Save changes" }).click();
  await expect(change).toBeHidden();
  await expect(access.getByTestId("access-resource").first()).not.toContainText("Use mouse and keyboard");
  await access.getByRole("button", { name: "Close" }).click();

  await page.goto(first);
  const timeline = page.getByTestId("timeline");
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 120_000 });
  const denied = timeline.locator('[data-type="tool.denied"]');
  await expect(denied).toHaveCount(1);
  await expect(denied).toHaveAttribute("data-kind", "denied");
  await expect(denied).toContainText("Denied: no permission for this");
  await expect(denied).toContainText("desktop.input");
  await expect(timeline.locator('[data-type="tool.succeeded"]').first()).toBeVisible(); // the read-only parts still worked
  await expectNoAxeViolations(page);

  // 3. restore write access, run again and REVOKE mid-run: the next call is refused and the timeline says why
  await page.getByRole("link", { name: "Agents" }).click();
  access = await openAccess(page, name);
  await access.getByTestId("access-resource").first().getByRole("button", { name: "Change" }).click();
  const restore = page.getByRole("dialog", { name: "Change access" });
  await restore.getByRole("checkbox", { name: /Use mouse and keyboard/ }).check();
  await restore.getByRole("button", { name: "Save changes" }).click();
  await expect(restore).toBeHidden();
  await access.getByRole("button", { name: "Close" }).click();

  const second = await runScript(page, name, "permissions-probe");
  access = await openAccess(page, name);
  const row = access.getByTestId("access-resource").first();
  await row.getByRole("button", { name: "Revoke" }).click();
  await row.getByRole("button", { name: "Confirm: revoke now" }).click();
  await expect(access.getByTestId("no-resources")).toBeVisible();
  await access.getByRole("button", { name: "Close" }).click();

  await page.goto(second);
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 120_000 });
  const revoked = page.getByTestId("timeline").locator('[data-type="grant.revoked"]');
  await expect(revoked).toHaveCount(1);
  await expect(revoked).toHaveAttribute("data-kind", "revoked");
  await expect(revoked).toContainText("Access revoked");
  const refused = page.getByTestId("timeline").locator('[data-type="tool.denied"]');
  await expect(refused.first()).toContainText("Denied: access was revoked");
  await expect(refused).toHaveCount(3); // the second screenshot, the click and the last screenshot: nothing got through after the revoke
  await expectNoAxeViolations(page);

  // the resource view no longer lists the agent
  await page.getByRole("link", { name: "Resources" }).click();
  await page.getByTestId("resource-row").filter({ hasText: "desktop ·" }).first().getByRole("button", { name: "Access" }).click();
  const after = page.getByRole("dialog").filter({ has: page.getByTestId("resource-detail") });
  await expect(after.getByTestId("resource-agent").filter({ hasText: name })).toHaveCount(0);
});
