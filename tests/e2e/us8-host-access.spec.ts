import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_WEB_PORT } from "./env.ts";

const PASSPHRASE = process.env["NEXUS_E2E_PASSPHRASE"] ?? "e2e-local-passphrase-123";
const suffix = `h${Date.now().toString(36)}`;
const CSRF = { "x-nexus-csrf": "1", origin: `http://127.0.0.1:${E2E_WEB_PORT}` };
/** The host-*.json scripts name these paths, so they are fixed. */
const BASE = "/tmp/nexus-e2e-host";
const SHARE = join(BASE, "share");
const SECRET = "TOP-SECRET-OUTSIDE-THE-SHARED-FOLDER";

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

async function createAgent(page: Page, name: string, tools: RegExp[]): Promise<string> {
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
  const agents = (await (await page.request.get("/api/agents")).json()) as Array<{ id: string; name: string }>;
  const id = agents.find((a) => a.name === name)?.id;
  expect(id).toBeTruthy();
  return id ?? "";
}

async function grant(page: Page, agentId: string, resourceId: string, capabilities: string[]): Promise<void> {
  const r = await page.request.post("/api/grants", { data: { agentId, targetKind: "resource", resourceId, capabilities }, headers: CSRF });
  expect(r.status(), await r.text()).toBe(201);
}

async function runScript(page: Page, agentName: string, script: string): Promise<string> {
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByTestId("agent-row").filter({ hasText: agentName }).getByRole("button", { name: "Run task" }).click();
  await page.getByRole("dialog").getByLabel("Task").fill(`script:${script} probe`);
  await page.getByRole("dialog").getByRole("button", { name: "Run task" }).click();
  await expect(page).toHaveURL(/\/executions\/[0-9a-f-]{36}$/);
  return page.url();
}

async function hostResources(page: Page): Promise<Array<{ id: string; type: string; name: string }>> {
  return ((await (await page.request.get("/api/host")).json()) as { capabilities: Array<{ id: string; type: string; name: string }> }).capabilities;
}

test.use({ actionTimeout: 30_000 });

test.beforeAll(() => {
  rmSync(BASE, { recursive: true, force: true });
  mkdirSync(join(SHARE, "docs"), { recursive: true });
  writeFileSync(join(SHARE, "docs", "readme.md"), "# Shared notes\nhello from the host");
  writeFileSync(join(BASE, "secret.txt"), SECRET);
  symlinkSync(join(BASE, "secret.txt"), join(SHARE, "docs", "link-to-secret"));
});
test.afterAll(() => {
  rmSync(BASE, { recursive: true, force: true });
});

test("V8: host access — nothing by default, a read-only folder, escapes rejected and audited, a restricted terminal that asks first, revoke mid-run", async ({ page }) => {
  test.setTimeout(420_000);
  await signIn(page);
  await addScriptedProvider(page);

  // 1. fresh install: nothing is shared (FR-031)
  await page.getByRole("link", { name: "Host access" }).click();
  await expect(page.getByRole("heading", { name: "Host access" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Nothing on this computer is shared with agents" })).toBeVisible();
  await expect(page.getByTestId("bridge-status")).toContainText("Nothing is shared");
  await expect(page.getByTestId("host-capability")).toHaveCount(0);
  await expectNoAxeViolations(page);

  // 2. the form refuses what would share too much, and says why
  await page.getByRole("button", { name: "Share a folder" }).first().click();
  const folder = page.getByRole("dialog", { name: "Share a folder with agents" });
  await folder.getByLabel("Name").fill("Whole computer");
  await folder.getByLabel("Folder on this computer").fill("/");
  await folder.getByRole("button", { name: "Share folder" }).click();
  await expect(folder).toContainText("The whole computer cannot be shared");
  await folder.getByLabel("Folder on this computer").fill(join(BASE, "does-not-exist"));
  await folder.getByRole("button", { name: "Share folder" }).click();
  await expect(folder).toContainText("does not exist on this machine");
  await expectNoAxeViolations(page);

  // 3. share one folder, read only (recommended default)
  await folder.getByLabel("Name").fill("Shared notes");
  await folder.getByLabel("Folder on this computer").fill(SHARE);
  await expect(folder.getByRole("radio", { name: /Read only/ })).toBeChecked();
  await folder.getByRole("button", { name: "Share folder" }).click();
  await expect(folder).toBeHidden();
  const card = page.getByTestId("host-capability").filter({ hasText: "Shared notes" });
  await expect(card).toContainText("read only");
  await expect(card.getByText("available", { exact: true })).toBeVisible({ timeout: 15_000 });
  await card.getByRole("button", { name: "Inspect" }).click();
  await expect(card.getByTestId("host-details")).toContainText(SHARE);
  await expect(card.getByTestId("host-details")).toContainText("They cannot change or delete anything");
  await expect(page.getByTestId("bridge-status")).toContainText("Host bridge running");

  // 4. allow a restricted terminal: only ls and a bounded sleep, only in the shared folder
  await page.getByRole("button", { name: "Allow a terminal" }).first().click();
  const term = page.getByRole("dialog", { name: "Allow a restricted terminal" });
  await term.getByLabel("Name").fill("List files");
  await term.getByLabel(/Commands agents may run/).fill("/bin/sh");
  await term.getByLabel(/Folders they may run in/).fill(SHARE);
  await term.getByRole("button", { name: "Allow terminal" }).click();
  await expect(term).toContainText("can run any other program");
  await term.getByLabel(/Commands agents may run/).fill("/usr/bin/ls\n/usr/bin/sleep :: [0-9.]+");
  await term.getByRole("button", { name: "Allow terminal" }).click();
  await expect(term).toBeHidden();
  const termCard = page.getByTestId("host-capability").filter({ hasText: "List files" });
  await expect(termCard).toContainText("2 commands");
  await expectNoAxeViolations(page);

  // 5. an agent that may only READ the folder: reads inside, is refused outside and through links, cannot write
  const readerName = `Host reader ${suffix}`;
  const readerId = await createAgent(page, readerName, [/host_fs\.read/, /host_fs\.list/]);
  const caps = await hostResources(page);
  const folderId = caps.find((c) => c.type === "host_filesystem")?.id ?? "";
  const terminalId = caps.find((c) => c.type === "host_terminal")?.id ?? "";
  expect(folderId && terminalId).toBeTruthy();
  await grant(page, readerId, folderId, ["host_fs.read"]);
  await runScript(page, readerName, "host-read");
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 120_000 });
  const timeline = page.getByTestId("timeline");
  await expect(timeline.locator('[data-type="tool.succeeded"]')).toHaveCount(1);
  await expect(timeline.locator('[data-type="tool.failed"]')).toHaveCount(2);
  await expect(timeline.locator('[data-type="tool.denied"]')).toHaveCount(1); // the write: this agent was never given it
  await expect(timeline).not.toContainText(SECRET);
  expect(readFileSync(join(SHARE, "docs", "readme.md"), "utf8")).toContain("hello from the host");
  await expectNoAxeViolations(page);

  // 6. the rejections are in the audit trail with the contract's codes
  await page.getByRole("link", { name: "Audit" }).click();
  await page.getByLabel("Action").selectOption("operation.*");
  const rows = page.getByTestId("audit-row");
  await expect(rows.filter({ hasText: "HOST_PATH_OUTSIDE_ROOT" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "HOST_SYMLINK_ESCAPE" })).toHaveCount(1);
  await page.getByLabel("Action").selectOption("");
  await expect(rows.filter({ hasText: "host_capability.enabled" })).toHaveCount(2);

  // 7. the terminal: the enabled command asks first; one nobody enabled is refused before anyone is asked
  const termAgent = `Host shell ${suffix}`;
  const termAgentId = await createAgent(page, termAgent, [/host_terminal\.exec/]);
  await grant(page, termAgentId, terminalId, ["host_terminal.exec"]);
  await runScript(page, termAgent, "host-terminal");
  await expect(page.getByTestId("execution-status")).toContainText("waiting for approval", { timeout: 60_000 });
  const approval = page.getByTestId("approval-panel");
  await expect(approval.getByTestId("approval-operation")).toHaveText("host_terminal.exec");
  await expect(approval.getByTestId("approval-params")).toContainText("/usr/bin/ls");
  await approval.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 120_000 });
  const t2 = page.getByTestId("timeline");
  await expect(t2.locator('[data-type="tool.succeeded"]')).toHaveCount(1);
  await expect(t2.locator('[data-type="tool.denied"]')).toHaveCount(1);
  await expect(t2.locator('[data-type="tool.denied"]')).toContainText("not on the list enabled");
  expect(existsSync(join(SHARE, "docs", "readme.md"))).toBe(true);

  // 8. revoke the terminal while a command is running: it stops at once and the task is told
  await runScript(page, termAgent, "host-sleep");
  await expect(page.getByTestId("approval-panel")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("approval-panel").getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("timeline").locator('[data-type="tool.executing"]')).toHaveCount(1, { timeout: 30_000 });
  const running = page.url();
  await page.getByRole("link", { name: "Host access" }).click();
  await page.getByTestId("host-capability").filter({ hasText: "List files" }).getByRole("button", { name: "Stop sharing List files" }).click();
  const revoke = page.getByRole("dialog", { name: "Stop sharing List files?" });
  await expect(revoke).toContainText("immediately");
  await revoke.getByRole("button", { name: "Stop sharing" }).click();
  await expect(page.getByTestId("host-capability").filter({ hasText: "List files" })).toHaveCount(0);
  await page.goto(running);
  await expect(page.getByTestId("timeline").locator('[data-type="tool.failed"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId("execution-status")).toContainText("completed", { timeout: 120_000 });

  // 9. stop sharing the folder: gone from the list and from the resources; the empty state is back
  await page.getByRole("link", { name: "Host access" }).click();
  await page.getByTestId("host-capability").filter({ hasText: "Shared notes" }).getByRole("button", { name: "Stop sharing Shared notes" }).click();
  const revokeFolder = page.getByRole("dialog", { name: "Stop sharing Shared notes?" });
  await expectNoAxeViolations(page);
  await revokeFolder.getByRole("button", { name: "Stop sharing" }).click();
  await expect(page.getByRole("region", { name: "Nothing on this computer is shared with agents" })).toBeVisible();
  expect(await hostResources(page)).toEqual([]);
  const resources = (await (await page.request.get("/api/resources")).json()) as Array<{ originKind: string }>;
  expect(resources.filter((r) => r.originKind === "host")).toEqual([]);
});
