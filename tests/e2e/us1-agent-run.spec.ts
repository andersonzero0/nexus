import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const PASSPHRASE = process.env["NEXUS_E2E_PASSPHRASE"] ?? "e2e-local-passphrase-123";

async function signIn(page: Page): Promise<void> {
  await page.goto("/");
  const field = page.getByLabel("Passphrase");
  await field.waitFor();
  await field.fill(PASSPHRASE);
  await page.getByRole("button", { name: /continue|create|sign in|set up|start/i }).click();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  // react-aria's hidden live announcer renders an empty role="img" (library false positive)
  const results = await new AxeBuilder({ page }).exclude("[data-live-announcer]").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help} -> ${v.nodes.map((n) => `${n.target.join(" ")} ${n.html.slice(0, 200)} ${(n.failureSummary ?? "").slice(0, 160)}`).join(" | ")}`)).toEqual([]);
}

test("V1: provider → agent → run → live timeline → cancel → delete credential", async ({ page }) => {
  await signIn(page);
  const suffix = Date.now().toString(36);

  // 1. add a provider (scripted kind: deterministic, nothing leaves the machine)
  await page.getByRole("link", { name: "Providers" }).click();
  await expect(page.getByRole("heading", { name: "Model providers" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No providers yet" })).toBeVisible();
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Add provider" }).first().click();
  const addDialog = page.getByRole("dialog", { name: "Add model provider" });
  await addDialog.getByLabel("Provider kind").selectOption("scripted");
  await addDialog.getByLabel("Label").fill(`Scripted ${suffix}`);
  await addDialog.getByRole("button", { name: "Add provider" }).click();
  const providerRow = page.getByTestId("provider-row").filter({ hasText: `Scripted ${suffix}` });
  await expect(providerRow).toBeVisible();
  await providerRow.getByRole("button", { name: "Verify" }).click();
  await expect(providerRow.getByText("valid", { exact: true })).toBeVisible();

  // 2. create an agent using it
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByRole("button", { name: "Create agent" }).first().click();
  const agentDialog = page.getByRole("dialog", { name: "Create agent" });
  await agentDialog.getByLabel("Name").fill(`Assistant ${suffix}`);
  await agentDialog.getByLabel("Provider").selectOption({ label: `Scripted ${suffix}` });
  await expect(agentDialog.getByLabel("Model")).toBeEnabled();
  await agentDialog.getByLabel("Model").selectOption({ index: 1 });
  await agentDialog.getByRole("checkbox", { name: /clock\.now/ }).check();
  await agentDialog.getByRole("checkbox", { name: /calculator\.evaluate/ }).check();
  await agentDialog.getByRole("button", { name: "Create agent" }).click();
  const agentRow = page.getByTestId("agent-row").filter({ hasText: `Assistant ${suffix}` });
  await expect(agentRow).toBeVisible();
  await expectNoAxeViolations(page);

  // 3. run a task: lands on the execution page, live timeline, result
  await agentRow.getByRole("button", { name: "Run task" }).click();
  await page.getByRole("dialog").getByLabel("Task").fill("What is 17% of 2340, and what time is it?");
  await page.getByRole("dialog").getByRole("button", { name: "Run task" }).click();
  await expect(page).toHaveURL(/\/executions\/[0-9a-f-]{36}$/);
  const timeline = page.getByTestId("timeline");
  await expect(timeline.locator('[data-type="tool.requested"]').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 30_000 });
  await expect(timeline.locator('[data-type="tool.succeeded"]').first()).toBeVisible();
  await expect(page.getByTestId("result")).not.toBeEmpty();
  await expectNoAxeViolations(page);

  // 4. a long task can be cancelled from the UI
  await page.getByRole("link", { name: "Agents" }).click();
  await agentRow.getByRole("button", { name: "Run task" }).click();
  await page.getByRole("dialog").getByLabel("Task").fill("script:long-running wait a long time");
  await page.getByRole("dialog").getByRole("button", { name: "Run task" }).click();
  await expect(page.getByTestId("execution-status")).toContainText("running", { timeout: 30_000 });
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("execution-status")).toContainText("cancelled", { timeout: 10_000 });

  // 5. deleting the credential leaves the agent unrunnable: PROVIDER_CREDENTIAL_MISSING
  await page.getByRole("link", { name: "Providers" }).click();
  await providerRow.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete credential" }).click();
  await expect(page.getByText(`Deleted “Scripted ${suffix}”`)).toBeVisible();
  await expect(page.getByText(`Assistant ${suffix}`)).toBeVisible();
  const res = await page.request.post(`/api/agents/${await agentIdByName(page, `Assistant ${suffix}`)}/executions`, { data: { task: "hello" }, headers: { "x-nexus-csrf": "1" } });
  expect(res.status()).toBe(422);
  expect((await res.json()) as { code: string }).toMatchObject({ code: "PROVIDER_CREDENTIAL_MISSING" });
});

async function agentIdByName(page: Page, name: string): Promise<string> {
  const res = await page.request.get("/api/agents");
  const agents = (await res.json()) as Array<{ id: string; name: string }>;
  const found = agents.find((a) => a.name === name);
  if (!found) throw new Error(`agent ${name} not found`);
  return found.id;
}
