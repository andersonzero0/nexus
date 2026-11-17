import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

const PASSPHRASE = process.env["NEXUS_E2E_PASSPHRASE"] ?? "e2e-local-passphrase-123";
const suffix = `a${Date.now().toString(36)}`;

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
  await dlg.getByLabel("Name").fill(`Approvals ${suffix}`);
  await dlg.getByLabel(/CPU cores/).fill("1");
  await dlg.getByLabel(/Memory in MB/).fill("2048");
  await expect(dlg.getByRole("button", { name: "Create and start" })).toBeEnabled({ timeout: 60_000 });
  await dlg.getByRole("button", { name: "Create and start" }).click();
  await expect(page.getByTestId("environment-row").filter({ hasText: `Approvals ${suffix}` }).getByText("running", { exact: true })).toBeVisible({ timeout: 150_000 });
  await page.getByRole("link", { name: "Resources" }).click();
  await expect(page.getByTestId("resource-row").filter({ hasText: "desktop ·" }).first().getByText("available", { exact: true })).toBeVisible();
}

async function createAgent(page: Page, name: string, tools: RegExp[]): Promise<void> {
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByRole("button", { name: "Create agent" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Create agent" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Provider").selectOption({ label: `Scripted ${suffix}` });
  await expect(dialog.getByLabel("Model")).toBeEnabled();
  await dialog.getByLabel("Model").selectOption({ index: 1 });
  for (const t of tools) await dialog.getByRole("checkbox", { name: t }).check();
  await dialog.getByRole("button", { name: "Create agent" }).click();
  await expect(page.getByTestId("agent-row").filter({ hasText: name })).toBeVisible();
}

async function grantDesktop(page: Page, agentName: string, labels: RegExp[]): Promise<void> {
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByTestId("agent-row").filter({ hasText: agentName }).getByRole("button", { name: "Access" }).click();
  const access = page.getByRole("dialog", { name: `What “${agentName}” can access` });
  await access.getByRole("button", { name: "Give access to a resource" }).click();
  const grant = page.getByRole("dialog", { name: "Give an agent access" });
  const value = await grant.getByLabel("Resource").locator("option", { hasText: "(desktop)" }).first().getAttribute("value");
  await grant.getByLabel("Resource").selectOption(value ?? "");
  for (const l of labels) await grant.getByRole("checkbox", { name: l }).check();
  await grant.getByRole("button", { name: "Grant access" }).click();
  await expect(grant).toBeHidden();
  await access.getByRole("button", { name: "Close" }).click();
}

async function runScript(page: Page, agentName: string, script: string): Promise<string> {
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByTestId("agent-row").filter({ hasText: agentName }).getByRole("button", { name: "Run task" }).click();
  await page.getByRole("dialog").getByLabel("Task").fill(`script:${script} probe`);
  await page.getByRole("dialog").getByRole("button", { name: "Run task" }).click();
  await expect(page).toHaveURL(/\/executions\/[0-9a-f-]{36}$/);
  return page.url();
}

/** Approvals page → "Add a setting": desktop input asks first. */
async function askFirstForDesktopInput(page: Page): Promise<Locator> {
  await page.getByRole("link", { name: "Approvals" }).click();
  await expect(page.getByTestId("policies-panel")).toBeVisible();
  const existing = page.getByTestId("policy-row").filter({ hasText: "desktop.input" });
  if ((await existing.count()) === 0) {
    await page.getByRole("button", { name: "Add a setting" }).click();
    const form = page.getByRole("form", { name: "New approval policy" });
    await form.getByLabel("Capability", { exact: true }).selectOption("desktop.input");
    await form.getByLabel("When the agent does this", { exact: true }).selectOption("ask");
    await form.getByRole("button", { name: "Add policy" }).click();
  }
  const row = page.getByTestId("policy-row").filter({ hasText: "desktop.input" });
  await expect(row).toContainText("Ask me first");
  return row;
}

test("V4: ask first, approve, reject, highlighted pending request, persistence", async ({ page, context }) => {
  test.setTimeout(480_000);
  await signIn(page);
  await addScriptedProvider(page);
  await ensureDesktop(page);

  const name = `Approver ${suffix}`;
  await createAgent(page, name, [/desktop\.screenshot/, /desktop\.mouse/]);
  await grantDesktop(page, name, [/See the screen/, /Use mouse and keyboard/]);

  // the approval setting lives in the UI: per resource type, with an expiry choice and the "no answer = rejected" rule
  const policy = await askFirstForDesktopInput(page);
  await expect(page.getByTestId("policies-panel")).toContainText("An unanswered request is always treated as a rejection");
  await expect(policy.getByLabel("Expiry for desktop.input")).toBeEnabled();
  await expectNoAxeViolations(page);

  // 1. the agent asks; nothing has run, the task says it is waiting, and the request is on screen within seconds
  const first = await runScript(page, name, "approval-click");
  await expect(page.getByTestId("execution-status")).toContainText("waiting for approval", { timeout: 60_000 });
  const panel = page.getByTestId("approval-panel");
  await expect(panel).toBeVisible({ timeout: 5_000 });
  const card = panel.getByTestId("approval-card");
  await expect(card.getByTestId("approval-agent")).toHaveText(name);
  await expect(card.getByTestId("approval-operation")).toHaveText("desktop.mouse");
  await expect(card.getByTestId("approval-resource")).toContainText(/desktop/i);
  await expect(card.getByTestId("approval-params")).toContainText('"x": 320');
  await expect(page.getByTestId("timeline").locator('[data-type="approval.requested"]')).toContainText("Waiting for your approval: desktop.mouse");
  await expect(page.getByTestId("timeline").locator('[data-type="tool.succeeded"]')).toHaveCount(0);
  await expectNoAxeViolations(page);

  // 2. it is highlighted where the user lands (Home) and in the navigation, and survives a reload and a brand-new tab
  await page.getByRole("link", { name: "Home" }).click();
  const home = page.getByTestId("home-approvals");
  await expect(home).toBeVisible();
  await expect(home).toContainText("1 action is waiting for your approval");
  await expect(page.getByTestId("pending-badge")).toHaveText("1");
  await expectNoAxeViolations(page);
  await page.goto(first);
  await page.reload();
  await expect(page.getByTestId("approval-panel")).toBeVisible();
  const other = await context.newPage();
  await other.goto("/approvals");
  await expect(other.getByTestId("pending-approvals").getByTestId("approval-card")).toHaveCount(1);
  await other.close();

  // 3. approve with a note: the agent resumes, the task finishes, and the history says it ran
  await page.getByTestId("approval-panel").getByLabel(/Note/).fill("go ahead");
  await page.getByTestId("approval-panel").getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 120_000 });
  await expect(page.getByTestId("result")).toContainText("approval flow finished");
  await expect(page.getByTestId("approval-panel")).toHaveCount(0);
  const timeline = page.getByTestId("timeline");
  await expect(timeline.locator('[data-type="approval.decided"]')).toContainText("You approved the action");
  await expect(timeline.locator('[data-type="approval.decided"]')).toContainText("go ahead");
  await expect(timeline.locator('[data-type="tool.succeeded"]')).toHaveCount(1);
  await expect(page.getByTestId("pending-badge")).toHaveCount(0);
  await page.getByRole("link", { name: "Approvals" }).click();
  const done = page.getByTestId("approval-card").filter({ hasText: "Approved" }).first();
  await expect(done).toContainText("Ran and succeeded");
  await expect(done).toContainText("“go ahead”");

  // 4. reject: the action never runs, the agent is told, the task still finishes
  const second = await runScript(page, name, "approval-click");
  await expect(page.getByTestId("approval-panel")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("approval-panel").getByRole("button", { name: "Reject" }).click();
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 120_000 });
  const t2 = page.getByTestId("timeline");
  await expect(t2.locator('[data-type="approval.decided"]')).toContainText("You rejected the action");
  await expect(t2.locator('[data-type="tool.denied"]')).toContainText("Denied: you rejected this action");
  await expect(t2.locator('[data-type="tool.succeeded"]')).toHaveCount(0);
  await expect(page.getByTestId("approval-panel")).toHaveCount(0);
  await page.goto(second);
  await expectNoAxeViolations(page);

  // 5. the decision history keeps both, newest first, with what became of the action
  await page.getByRole("link", { name: "Approvals" }).click();
  const recent = page.getByRole("list", { name: "Decided approvals" }).getByTestId("approval-card");
  await expect(recent).toHaveCount(2);
  await expect(recent.first()).toContainText("Rejected");
  await expect(recent.first()).toContainText("Did not run");
  await expect(recent.nth(1)).toContainText("Approved");
  await expectNoAxeViolations(page);
});
