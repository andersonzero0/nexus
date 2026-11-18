import AxeBuilder from "@axe-core/playwright";
import { startTestMcpServer, type TestMcpServer } from "@nexus/testkit";
import { expect, test, type Page } from "@playwright/test";

const PASSPHRASE = process.env["NEXUS_E2E_PASSPHRASE"] ?? "e2e-local-passphrase-123";
const suffix = `m${Date.now().toString(36)}`;
const PORT = 7791;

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

test.use({ actionTimeout: 30_000 });

let server: TestMcpServer | undefined;
test.afterAll(async () => {
  await server?.close();
});

test("V9: MCP integration — register, tools listed ungranted, per-agent grant, ask first, disable, disconnected and back, remove", async ({ page }) => {
  test.setTimeout(300_000);
  server = await startTestMcpServer({ port: PORT });
  await signIn(page);
  await addScriptedProvider(page);

  // an agent exists first; it holds no integration tool
  const agentName = `MCP agent ${suffix}`;
  await page.getByRole("link", { name: "Agents" }).click();
  await page.getByRole("button", { name: "Create agent" }).first().click();
  const create = page.getByRole("dialog", { name: "Create agent" });
  await create.getByLabel("Name").fill(agentName);
  await create.getByLabel("Provider").selectOption({ label: `Scripted ${suffix}` });
  await expect(create.getByLabel("Model")).toBeEnabled();
  await create.getByLabel("Model").selectOption({ index: 1 });
  await create.getByRole("button", { name: "Create agent" }).click();
  await expect(page.getByTestId("agent-row").filter({ hasText: agentName })).toBeVisible();

  // 1. nothing connected yet
  await page.getByRole("link", { name: "Integrations" }).click();
  await expect(page.getByRole("region", { name: "No integrations yet" })).toBeVisible();
  await expectNoAxeViolations(page);

  // 2. the form refuses an unencrypted remote address
  await page.getByRole("button", { name: "Connect a server" }).first().click();
  const form = page.getByRole("dialog", { name: "Connect an MCP server" });
  await form.getByLabel("Name").fill("Test server");
  await form.getByLabel("Server address").fill("http://example.com/mcp");
  await form.getByRole("button", { name: "Connect" }).click();
  await expect(form).toContainText("Use an https:// address");

  // 3. connect the loopback test server: reachable, 8 tools
  await form.getByLabel("Server address").fill(server.url);
  await form.getByRole("button", { name: "Connect" }).click();
  await expect(form).toBeHidden();
  const row = page.getByTestId("integration-row").filter({ hasText: "Test server" });
  await expect(row).toContainText("8 tools");
  await expect(row.getByText("available", { exact: true })).toBeVisible();

  // 4. every tool is listed and granted to nobody
  await row.getByRole("button", { name: "Tools of Test server" }).click();
  const dialog = page.getByRole("dialog", { name: "Test server: tools" });
  const tools = dialog.getByTestId("mcp-tool");
  await expect(tools).toHaveCount(8);
  await expect(dialog.getByText("Not granted to any agent")).toHaveCount(8);
  await expectNoAxeViolations(page);

  // 5. give the agent ONE tool; only that tool shows the agent
  const echo = tools.filter({ hasText: "Echoes the text back." });
  await echo.getByLabel("Give an agent access to echo").selectOption({ label: agentName });
  await echo.getByRole("button", { name: "Give access" }).click();
  await expect(echo.getByTestId("mcp-tool-access")).toContainText(agentName);
  await expect(dialog.getByText("Not granted to any agent")).toHaveCount(7);
  const agents = (await (await page.request.get("/api/agents")).json()) as Array<{ id: string; name: string }>;
  const agent = (await (await page.request.get(`/api/agents/${agents.find((a) => a.name === agentName)?.id ?? ""}`)).json()) as { toolKeys: string[] };
  expect(agent.toolKeys.filter((k) => k.startsWith("mcp."))).toHaveLength(1);

  // 6. ask first for that tool, and disable another
  await echo.getByLabel("Ask me before echo runs").click(); // controlled: it flips once the server has saved it
  await expect(echo.getByLabel("Ask me before echo runs")).toBeChecked();
  const add = tools.filter({ hasText: "Adds two numbers." });
  await add.getByLabel("Enable add").click();
  await expect(add.getByLabel("Enable add")).not.toBeChecked();
  await page.reload();
  await page.getByTestId("integration-row").filter({ hasText: "Test server" }).getByRole("button", { name: "Tools of Test server" }).click();
  const again = page.getByRole("dialog", { name: "Test server: tools" }).getByTestId("mcp-tool");
  await expect(again.filter({ hasText: "Echoes the text back." }).getByLabel("Ask me before echo runs")).toBeChecked();
  await expect(again.filter({ hasText: "Adds two numbers." }).getByLabel("Enable add")).not.toBeChecked();

  // 7. the server goes away: disconnected at once on refresh, and back when it returns
  await server.close();
  const detail = page.getByRole("dialog", { name: "Test server: tools" });
  await detail.getByRole("button", { name: "Refresh the tool list" }).click();
  await expect(detail.getByText("disconnected", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(detail).toContainText("Calls to its tools fail at once");
  server = await startTestMcpServer({ port: PORT });
  await detail.getByRole("button", { name: "Refresh the tool list" }).click();
  await expect(detail.getByText("available", { exact: true })).toBeVisible({ timeout: 15_000 });
  await detail.getByRole("button", { name: "Close" }).click();

  // 8. remove it: the agent loses the tool at once
  await page.getByTestId("integration-row").filter({ hasText: "Test server" }).getByRole("button", { name: "Remove Test server" }).click();
  const confirm = page.getByRole("dialog", { name: "Remove Test server?" });
  await expect(confirm).toContainText("immediately");
  await expectNoAxeViolations(page);
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("region", { name: "No integrations yet" })).toBeVisible();
  const after = (await (await page.request.get(`/api/agents/${agents.find((a) => a.name === agentName)?.id ?? ""}`)).json()) as { toolKeys: string[] };
  expect(after.toolKeys.filter((k) => k.startsWith("mcp."))).toHaveLength(0);
});
