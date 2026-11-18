import { expect, test, type Locator, type Page } from "@playwright/test";
import { block, clearWorkspace, expectNoAxeViolations, listJson, resetPlatform, signIn, CSRF } from "./helpers.ts";

// Spec 002 US10: do everything from the canvas, quickly (quickstart R10). One platform, serial.
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

interface Template { id: string; key: string; manifest: { params: { cpuCores: { min: number; max: number }; memoryMb: { min: number; max: number } } } }
interface Env { id: string; name: string; status: string; cpuCores: number; memoryMb: number }

const LOCAL_URL = "http://127.0.0.1:11434/v1";
const memoryLabel = (mb: number): string => (mb >= 1024 ? `${String(Math.round((mb / 1024) * 10) / 10)} GB` : `${String(mb)} MB`);
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

const panelOf = (page: Page, name: RegExp | string): Locator => page.getByRole("complementary", { name });
const agentHandle = (page: Page, name: string): Locator => block(page, "agent", name).locator('.react-flow__handle[data-handleid="agent"]');
const viewport = async (page: Page): Promise<{ x: number; y: number; zoom: number }> => {
  await page.waitForTimeout(500); // the arrangement is saved 300 ms after the last change
  return page.evaluate(() => (JSON.parse(localStorage.getItem("nexus.workspace.v1") ?? "{}") as { viewport: { x: number; y: number; zoom: number } }).viewport);
};

async function dragToEmpty(page: Page, from: Locator): Promise<void> {
  const a = await from.boundingBox();
  const canvas = await page.getByTestId("workspace-canvas").boundingBox();
  if (!a || !canvas) throw new Error("drag endpoints not visible");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * 0.7, canvas.y + 90, { steps: 12 });
  await page.mouse.up();
}

test("empty platform: + Agent offers 'Connect a model' inline (base URL prefilled), then creates the agent at the click spot", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
  await clearWorkspace(page);
  await page.goto("/");
  await expect(page.getByTestId("first-run")).toBeVisible();

  await page.getByRole("button", { name: "New…" }).click();
  await page.getByRole("menu", { name: "Create" }).getByRole("menuitem", { name: "Agent" }).click();
  const quick = page.getByTestId("quick-create");
  const connect = quick.getByRole("form", { name: "Connect a model" });
  await expect(connect).toBeVisible();
  await expect(connect.getByLabel("Base URL")).toHaveValue(LOCAL_URL);
  await connect.getByLabel("Kind").selectOption({ label: "Scripted (deterministic, local)" });
  await connect.getByRole("button", { name: "Connect" }).click();

  const form = quick.getByRole("form", { name: "New agent" });
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Name")).toHaveValue("Agent 1");
  await expect(form.getByLabel("Model", { exact: true })).toBeEnabled();
  await form.getByRole("button", { name: "Create agent" }).click();
  await expect(block(page, "agent", "Agent 1")).toBeVisible();
  await expect(page.getByTestId("first-run")).toBeHidden();
  const [agent] = await listJson<{ name: string; providerLabel: string | null; modelId: string | null }>(page.request, "/agents");
  expect(agent?.modelId).not.toBeNull();

  // double-click on empty canvas: the menu opens there and the next agent lands near that spot
  const canvas = await page.getByTestId("workspace-canvas").boundingBox();
  if (!canvas) throw new Error("no canvas");
  // a spot that really is empty pane (a double-click on a block would open its panel instead)
  const candidates = [[0.7, 0.6], [0.8, 0.8], [0.2, 0.8], [0.85, 0.3], [0.15, 0.3]].map(([fx, fy]) => ({ x: canvas.x + canvas.width * (fx ?? 0), y: canvas.y + canvas.height * (fy ?? 0) }));
  let spot = candidates[0] ?? { x: canvas.x, y: canvas.y };
  for (const c of candidates) {
    if (await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains("react-flow__pane") ?? false, c)) {
      spot = c;
      break;
    }
  }
  await page.mouse.dblclick(spot.x, spot.y);
  await page.getByRole("menu", { name: "Create" }).getByRole("menuitem", { name: "Agent" }).click();
  await page.getByTestId("quick-create").getByRole("form", { name: "New agent" }).getByRole("button", { name: "Create agent" }).click();
  const second = block(page, "agent", "Agent 2");
  await expect(second).toBeVisible();
  const box = await second.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.hypot((box?.x ?? 0) - spot.x, (box?.y ?? 0) - spot.y)).toBeLessThan(450);
  // creating a second agent made no second model connection
  expect((await listJson<unknown>(page.request, "/providers")).length).toBe(1);
});

test("+ Machine: three actions, name 'Machine N', Medium preset equal to the clamped template limits; the created machine has exactly those values", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await page.goto("/");
  const templates = await listJson<Template>(page.request, "/environment-templates");
  const template = templates.find((t) => t.key === "linux-desktop") ?? templates[0];
  if (!template) throw new Error("no template");
  const cpu = clamp(2, template.manifest.params.cpuCores.min, template.manifest.params.cpuCores.max);
  const mem = clamp(4096, template.manifest.params.memoryMb.min, template.manifest.params.memoryMb.max);

  await page.getByRole("button", { name: "New…" }).click(); // action 1
  await page.getByRole("menu", { name: "Create" }).getByRole("menuitem", { name: "Machine" }).click(); // action 2
  const form = page.getByTestId("quick-create").getByRole("form", { name: "New machine" });
  await expect(form.getByLabel("Name")).toHaveValue("Machine 1");
  await expect(form.getByTestId("quick-machine-cpu")).toHaveText(String(cpu));
  await expect(form.getByTestId("quick-machine-memory")).toHaveText(memoryLabel(mem));
  const create = form.getByRole("button", { name: "Create", exact: true });
  await expect(create).toBeEnabled({ timeout: 90_000 });
  await create.click(); // action 3
  const machine = block(page, "environment", "Machine 1");
  await expect(machine).toBeVisible();
  const [env] = await listJson<Env>(page.request, "/environments");
  expect(env?.cpuCores).toBe(cpu);
  expect(env?.memoryMb).toBe(mem);
  // it either runs, or — on a host with less free memory than Medium needs — fails IN PLACE with the reason (never disappears)
  await expect(machine).toContainText(/creating|starting|running|failed/i);
  await expect.poll(async () => (await listJson<Env>(page.request, "/environments"))[0]?.status, { timeout: 180_000, intervals: [2000] }).toMatch(/running|failed/);
  if ((await listJson<Env>(page.request, "/environments"))[0]?.status === "failed") await expect(machine).toContainText(/capacity|memory|failed/i);
  await expect(machine).toBeVisible();
  await page.request.delete(`/api/environments/${env?.id ?? ""}`, { headers: CSRF });
  await expect(block(page, "environment", "Machine 1")).toBeHidden({ timeout: 60_000 });
});

test("drag the agent's line into empty space: cancel creates nothing; 'New machine' is created, the line appears once it is running", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Tidy up" }).click();
  await page.waitForTimeout(600);
  const agent = "Agent 1";

  // Esc on the menu: nothing created
  await dragToEmpty(page, agentHandle(page, agent));
  const menu = page.getByRole("menu", { name: "Create and connect" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "New machine" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^New agent/ })).toHaveCount(0); // only compatible kinds
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  expect(await listJson<Env>(page.request, "/environments")).toHaveLength(0);

  // Cancel in the quick form: nothing created either
  await dragToEmpty(page, agentHandle(page, agent));
  await menu.getByRole("menuitem", { name: "New machine" }).click();
  await page.getByTestId("quick-create").getByRole("button", { name: "Cancel" }).click();
  expect(await listJson<Env>(page.request, "/environments")).toHaveLength(0);
  expect(await listJson<unknown>(page.request, "/grants?active=true")).toHaveLength(0);

  // the real thing
  await dragToEmpty(page, agentHandle(page, agent));
  await menu.getByRole("menuitem", { name: "New machine" }).click();
  const form = page.getByTestId("quick-create").getByRole("form", { name: "New machine" });
  await form.getByLabel("Size").selectOption("small"); // light enough for any host
  await expect(form.getByRole("button", { name: "Create", exact: true })).toBeEnabled({ timeout: 90_000 });
  await form.getByRole("button", { name: "Create", exact: true }).click();
  const panel = page.getByRole("dialog", { name: `Give ${agent} access to the new machine` });
  await expect(panel).toBeVisible();
  const machine = block(page, "environment", "Machine 1");
  await expect(machine).toBeVisible();
  await expect(machine).toContainText(/creating|starting/i); // `creating` while the panel is open
  await expect(page.getByTestId("edge-connection")).toHaveCount(0); // no line before the server says so
  await panel.getByRole("button", { name: "Connect when ready" }).click();
  await expect(panel).toContainText("nothing is granted before that");
  await expect(page.getByTestId("edge-connection")).toHaveCount(1, { timeout: 240_000 });
  await expect(panel).toBeHidden();
  const grants = await listJson<{ capabilities: string[] }>(page.request, "/grants?active=true");
  expect(grants.length).toBeGreaterThan(0);
  expect(grants.flatMap((g) => g.capabilities)).toContain("desktop.view");
});

test("machine panel: Add resource → terminal; Approvals tab sets an action to ask and /approvals shows the same", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.goto("/");
  const machine = block(page, "environment", "Machine 1");
  await expect(machine).toBeVisible();
  const before = await viewport(page);
  await machine.getByRole("button", { name: /^Open Machine 1/ }).click();
  const panel = panelOf(page, "Machine: Machine 1");
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/open=env/);
  expect(await viewport(page)).toEqual(before); // opening a panel never moves the canvas
  await panel.getByRole("tab", { name: "Details" }).click(); // a running machine opens on its Screen tab
  await expect(panel.getByTestId("machine-os")).toContainText("Linux");

  await panel.getByRole("button", { name: "Add resource", exact: true }).click();
  const quick = panel.getByRole("form", { name: "Add a resource" });
  await quick.getByLabel("Type").selectOption("terminal");
  await quick.getByRole("button", { name: "Add" }).click();
  await expect(panel.getByTestId("machine-resource").filter({ hasText: "Terminal of Machine 1" })).toBeVisible();
  await expectNoAxeViolations(page);

  await panel.getByRole("tab", { name: "Approvals" }).click();
  const setting = panel.locator('[data-testid="approval-setting"][data-capability="browser.interact"]');
  await expect(setting).toBeVisible();
  await setting.getByRole("switch").click(); // saved by the server, then re-rendered from its answer
  await expect(setting).toContainText("Asks for approval");
  const policies = await listJson<{ capabilityKey: string; resourceId: string | null; requiresApproval: boolean }>(page.request, "/approval-policies");
  expect(policies.some((p) => p.capabilityKey === "browser.interact" && p.resourceId !== null && p.requiresApproval)).toBe(true);

  // Esc closes the panel, focus returns to the block, the viewport is unchanged
  await panel.press("Escape");
  await expect(panel).toBeHidden();
  const envId = (await machine.getAttribute("data-id")) ?? "";
  await expect(page.locator(`.react-flow__node[data-id="env:${envId}"]`)).toBeFocused();
  expect(await viewport(page)).toEqual(before);

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Approvals" }).click();
  const row = page.getByTestId("policy-row").filter({ has: page.locator("code", { hasText: "browser.interact" }) }).first();
  await expect(row).toContainText("Ask me first");
});

test("models panel: add, verify, edit and remove a model connection without leaving the canvas", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Models" }).click();
  const panel = panelOf(page, "Model connections");
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(/open=models/);
  await panel.getByRole("button", { name: "Add a model connection" }).click();
  const dialog = page.getByRole("dialog", { name: "Add model provider" });
  await dialog.getByLabel("Provider kind").selectOption({ label: "Scripted (deterministic, local)" });
  await dialog.getByLabel("Label").fill("Panel scripted");
  await dialog.getByRole("button", { name: "Add provider" }).click();
  const row = panel.getByTestId("provider-row").filter({ hasText: "Panel scripted" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Verify" }).click();
  await expect(row).toContainText(/valid|verified/i);
  await row.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: /Edit “Panel scripted”/ });
  await edit.getByLabel("Label").fill("Panel scripted 2");
  await edit.getByRole("button", { name: "Save" }).click();
  const renamed = panel.getByTestId("provider-row").filter({ hasText: "Panel scripted 2" });
  await expect(renamed).toBeVisible();
  await expectNoAxeViolations(page);
  await renamed.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: /Delete “Panel scripted 2”/ }).getByRole("button", { name: "Delete credential" }).click();
  await expect(panel.getByTestId("provider-row").filter({ hasText: "Panel scripted 2" })).toHaveCount(0);
  await panel.press("Escape");
  await expect(panel).toBeHidden();
});

test("status strip and 'Back to workspace': Settings, the executions list and the live monitor return to the same viewport and selection", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  const strip = page.getByTestId("status-strip");
  await expect(strip.getByTestId("strip-machines")).toContainText("1 of 1 machine up");
  await expect(strip.getByTestId("strip-approvals")).toContainText("0 approvals waiting");
  await expect(strip.getByTestId("strip-tasks")).toContainText("0 tasks running");

  const agent = block(page, "agent", "Agent 1");
  await agent.click();
  await expect(agent).toHaveAttribute("data-selected", "true");
  const before = await viewport(page);
  const toolbar = page.getByRole("toolbar", { name: "Canvas tools" });

  await toolbar.getByRole("link", { name: "Settings" }).click();
  await page.getByTestId("back-to-workspace").click();
  await expect(page.getByTestId("workspace-canvas")).toBeVisible();
  await expect(block(page, "agent", "Agent 1")).toHaveAttribute("data-selected", "true");
  expect(await viewport(page)).toEqual(before);

  await toolbar.getByRole("link", { name: "Executions" }).click();
  await page.getByTestId("back-to-workspace").click();
  expect(await viewport(page)).toEqual(before);

  // the live monitor of a task
  const agentRow = (await listJson<{ id: string; name: string }>(page.request, "/agents")).find((a) => a.name === "Agent 1");
  const started = await page.request.post(`/api/agents/${agentRow?.id ?? ""}/executions`, { data: { task: "say hello" }, headers: CSRF });
  expect(started.ok(), await started.text()).toBe(true);
  const { executionId } = (await started.json()) as { executionId: string };
  await page.goto(`/executions/${executionId}`);
  await page.getByTestId("back-to-workspace").click();
  await expect(page.getByTestId("workspace-canvas")).toBeVisible();
  expect(await viewport(page)).toEqual(before);
});
