import { expect, test, type Page } from "@playwright/test";
import { block, clearWorkspace, CSRF, listJson, resetPlatform, seedAgent, seedEnvironment, seedGrant, seedProvider, signIn } from "./helpers.ts";

// Spec 002 SC-014 (canvas-only journey) and SC-015 (walk of contracts/canvas-inventory.md). Deep flows live in the story specs (named in comments);
// here every row is shown to be reachable FROM THE CANVAS, without visiting a list page.
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000, viewport: { width: 1440, height: 1100 } });

const LIST_PAGES = ["/agents", "/environments", "/resources", "/providers", "/approvals"];
const visited: string[] = [];
const watch = (page: Page): void => {
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) visited.push(new URL(f.url()).pathname);
  });
};
const agentName = "Journey agent";

test("SC-014: from no model connection to an approved, watched task using only the canvas (< 5 min)", async ({ page }) => {
  test.setTimeout(420_000);
  await signIn(page);
  await resetPlatform(page.request);
  await clearWorkspace(page);
  watch(page);
  await page.goto("/map");
  const started = Date.now();

  // 1. a model connection and an agent, inline
  await page.getByRole("button", { name: "New…" }).click();
  await page.getByRole("menu", { name: "Create" }).getByRole("menuitem", { name: "Agent", exact: true }).click();
  const quick = page.getByTestId("quick-create");
  const connect = quick.getByRole("form", { name: "Connect a model" });
  await connect.getByLabel("Kind").selectOption({ label: "Scripted (deterministic, local)" });
  await connect.getByRole("button", { name: "Connect" }).click();
  const form = quick.getByRole("form", { name: "New agent" });
  await form.getByLabel(/^Name\b/).fill(agentName);
  await form.getByRole("button", { name: "Create agent" }).click();
  const agent = block(page, "agent", agentName);
  await expect(agent).toBeVisible();

  // 2. let it move the mouse: add the tool in the agent's settings (a tool never grants access by itself)
  await agent.getByRole("button", { name: `Open ${agentName}` }).click();
  const card = page.getByRole("complementary", { name: `Agent: ${agentName}` });
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit agent" });
  await edit.getByRole("checkbox", { name: /desktop\.mouse/ }).check();
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(edit).toBeHidden();
  await card.press("Escape");

  // 3. drag the line into empty space → a new machine, access chosen while it starts
  await page.getByRole("button", { name: "Tidy up" }).click();
  await page.waitForTimeout(700);
  const handle = agent.locator('.react-flow__handle[data-handleid="agent"]');
  const hb = await handle.boundingBox();
  const canvas = await page.getByTestId("workspace-canvas").boundingBox();
  if (!hb || !canvas) throw new Error("no handle");
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * 0.7, canvas.y + 90, { steps: 12 });
  await page.mouse.up();
  await page.getByRole("menu", { name: "Create and connect" }).getByRole("menuitem", { name: "New machine" }).click();
  const machineForm = page.getByTestId("quick-create").getByRole("form", { name: "New machine" });
  await machineForm.getByLabel("Size").selectOption("small");
  await expect(machineForm.getByRole("button", { name: "Create", exact: true })).toBeEnabled({ timeout: 90_000 });
  await machineForm.getByRole("button", { name: "Create", exact: true }).click();
  const panel = page.getByRole("dialog", { name: `Give ${agentName} access to the new machine` });
  await expect(panel).toBeVisible();
  await panel.getByText("Screen", { exact: false }).first().click(); // open the Screen section
  await panel.getByLabel("Use mouse and keyboard").check();
  await panel.getByRole("button", { name: "Connect when ready" }).click();
  await expect(page.getByTestId("edge-connection")).toHaveCount(1, { timeout: 240_000 });

  // 4. the machine asks before the agent uses the mouse
  await page.getByRole("button", { name: "Fit everything" }).click(); // one action brings every block back into view
  await page.waitForTimeout(600);
  const machine = page.getByTestId("block-environment").first();
  await machine.getByRole("button", { name: /^Open / }).click();
  const mpanel = page.getByRole("complementary", { name: /^Machine: / });
  await mpanel.getByRole("tab", { name: "Approvals" }).click();
  const setting = mpanel.locator('[data-testid="approval-setting"][data-capability="desktop.input"]');
  const asks = setting.getByRole("switch");
  if (!(await asks.isChecked())) await asks.click();
  await expect(asks).toBeChecked();
  await expect(setting).toContainText("Asks for approval");
  await mpanel.press("Escape");

  // 5. a task, watched and approved on the canvas
  await page.getByRole("button", { name: "Fit everything" }).click(); // one action brings every block back into view
  await page.waitForTimeout(600);
  await agent.getByRole("button", { name: `Open ${agentName}` }).click();
  await card.getByRole("button", { name: "Give a task" }).click();
  const dialog = page.getByRole("dialog", { name: /Run a task with/ });
  await dialog.getByLabel("Task").fill("script:approval-click probe");
  await dialog.getByRole("button", { name: "Run task" }).click();
  await expect(agent.getByTestId("approval-pin")).toBeVisible({ timeout: 120_000 });
  await card.press("Escape");
  await page.getByRole("button", { name: "Fit everything" }).click(); // one action brings every block back into view
  await page.waitForTimeout(600);
  await machine.getByRole("button", { name: /^Open / }).click();
  await mpanel.getByRole("tab", { name: "Activity" }).click();
  await expect(mpanel.getByTestId("machine-using")).toContainText(`${agentName} is using`);
  await mpanel.getByTestId("machine-waiting").getByRole("button", { name: "Approve" }).click();
  await expect.poll(async () => ((await (await page.request.get("/api/executions?limit=5")).json()) as { items: Array<{ state: string }> }).items[0]?.state, { timeout: 90_000 }).toBe("completed");

  expect(Date.now() - started).toBeLessThan(5 * 60_000);
  expect(visited.filter((p) => LIST_PAGES.includes(p)), "no list page was opened").toEqual([]);
});

test("SC-015: every row of the canvas inventory is reachable from the canvas", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page);
  await resetPlatform(page.request);
  await clearWorkspace(page);
  const provider = await seedProvider(page.request, "Inventory scripted");
  const tools = await listJson<{ key: string; kind: string; resourceType: string | null }>(page.request, "/tools");
  const env = await seedEnvironment(page.request, "Inventory machine");
  const persistent = await page.request.post("/api/agents", { data: { name: "Remembering agent", providerCredentialId: provider.id, modelId: (await listJson<{ modelId: string }>(page.request, `/providers/${provider.id}/models`))[0]?.modelId, memoryMode: "persistent", toolKeys: [] }, headers: CSRF });
  expect(persistent.ok(), await persistent.text()).toBe(true);
  const sleepy = await seedAgent(page.request, "Inventory sleepy", provider.id, tools.filter((t) => t.key === "clock.now").map((t) => t.key));
  const desktop = (await listJson<{ id: string; type: string }>(page.request, "/resources")).find((r) => r.type === "desktop");
  await seedGrant(page.request, sleepy.id, desktop?.id ?? "", ["desktop.view"]);
  watch(page);
  await page.goto("/map");
  await page.getByRole("button", { name: "Fit everything" }).click();
  const toolbar = page.getByRole("toolbar", { name: "Canvas tools" });

  // Model connections (story spec: quick-create): panel with add / verify / edit / remove / models and prices
  await toolbar.getByRole("button", { name: "Models" }).click();
  const models = page.getByRole("complementary", { name: "Model connections" });
  await expect(models.getByRole("button", { name: "Add a model connection" })).toBeVisible();
  const row = models.getByTestId("provider-row").first();
  for (const name of ["Verify", "Edit", "Delete"]) await expect(row.getByRole("button", { name })).toBeVisible();
  await models.getByText("Models and prices").first().click();
  await expect(models.getByRole("button", { name: "Refresh models" })).toBeVisible();
  await models.press("Escape");

  // Agents: create (menu), edit / enable-disable / delete (card), memory (persistent), task controls
  await toolbar.getByRole("button", { name: "New…" }).click();
  const menu = page.getByRole("menu", { name: "Create" });
  for (const item of ["Agent", "Machine", "Manual resource", "Model connection", "Note", "Text", "Arrow", "Rectangle", "Group"]) await expect(menu.getByRole("menuitem", { name: item, exact: true })).toBeVisible();
  // reserved kinds: shown, disabled, with their hint
  await expect(menu.getByRole("menuitem", { name: /Integration/ })).toHaveAttribute("aria-disabled", "true");
  await expect(menu.getByRole("menuitem", { name: /Integration/ })).toContainText("coming with integrations");
  await expect(menu.getByRole("menuitem", { name: /This computer/ })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  await block(page, "agent", "Remembering agent").getByRole("button", { name: "Open Remembering agent" }).click();
  const card = page.getByRole("complementary", { name: "Agent: Remembering agent" });
  for (const name of ["Give a task", "Edit", "Disable", "Delete…"]) await expect(card.getByRole("button", { name })).toBeVisible();
  await expect(card.getByRole("tab", { name: "Memory" })).toBeVisible();
  await card.getByRole("button", { name: "Disable" }).click();
  const disable = page.getByRole("dialog", { name: /Disable/ });
  await expect(disable.getByRole("button", { name: "Disable, let running finish" })).toBeVisible();
  await expect(disable.getByRole("button", { name: "Disable and cancel running" })).toBeVisible();
  await disable.getByRole("button", { name: "Keep enabled" }).click();
  await card.getByRole("button", { name: "Delete…" }).click();
  const del = page.getByRole("dialog", { name: /Delete/ });
  await expect(del.getByRole("button", { name: "Delete agent, keep history" })).toBeVisible();
  await expect(del.getByRole("button", { name: "Delete agent and history" })).toBeVisible();
  await del.getByRole("button", { name: "Cancel" }).click();
  await card.press("Escape");

  // task controls on the agent block (cancel / pause / resume)
  const run = await page.request.post(`/api/agents/${sleepy.id}/executions`, { data: { task: "script:long-running inventory" }, headers: CSRF });
  expect(run.ok(), await run.text()).toBe(true);
  const sleepyBlock = block(page, "agent", "Inventory sleepy");
  await expect(sleepyBlock.getByTestId("agent-activity")).toBeVisible({ timeout: 20_000 });
  await sleepyBlock.getByRole("button", { name: "Task actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Cancel task" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Machines: quick create form, lifecycle on the block, panel tabs, manual resources, take control, approvals settings
  await toolbar.getByRole("button", { name: "New…" }).click();
  await page.getByRole("menu", { name: "Create" }).getByRole("menuitem", { name: "Machine", exact: true }).click();
  const quick = page.getByTestId("quick-create").getByRole("form", { name: "New machine" });
  await expect(quick.getByLabel("Size")).toBeVisible();
  await expect(quick.getByRole("button", { name: "Advanced…" })).toBeVisible();
  await page.keyboard.press("Escape");
  const machine = block(page, "environment", "Inventory machine");
  for (const a of ["Stop", "Restart", "Edit", "Delete"]) await expect(machine.getByRole("button", { name: `${a} Inventory machine`, exact: true })).toBeVisible();
  await machine.getByRole("button", { name: "Add resource to Inventory machine" }).click();
  const qr = page.getByTestId("quick-create").getByRole("form", { name: "Add a resource" });
  await expect(qr.getByLabel("Type")).toContainText("Terminal");
  await qr.getByRole("button", { name: "Add" }).click();
  await machine.getByRole("button", { name: "Open Inventory machine" }).click();
  const mp = page.getByRole("complementary", { name: "Machine: Inventory machine" });
  for (const tab of ["Screen", "Details", "Activity", "Logs", "Approvals"]) await expect(mp.getByRole("tab", { name: tab })).toBeVisible();
  await expect(mp.getByRole("button", { name: "Take control" })).toBeVisible({ timeout: 30_000 });
  await mp.getByRole("tab", { name: "Details" }).click();
  const manual = mp.getByTestId("machine-resource").filter({ hasText: "Terminal of Inventory machine" });
  await expect(manual.getByRole("button", { name: "Edit" })).toBeVisible();
  await expect(manual.getByRole("button", { name: "Delete" })).toBeVisible();
  await mp.getByRole("tab", { name: "Approvals" }).click();
  await expect(mp.getByTestId("approval-setting").first()).toBeVisible();
  await mp.getByRole("tab", { name: "Activity" }).click();
  await expect(mp.getByTestId("machine-waiting")).toBeVisible(); // approvals: the machine's "Waiting for you"
  await mp.press("Escape");

  // Access: the keyboard way to a line, and the outline lists the connection with its actions
  await block(page, "agent", "Inventory sleepy").click();
  await page.locator(".react-flow__node").filter({ has: block(page, "agent", "Inventory sleepy") }).focus();
  await page.keyboard.press("c");
  await expect(page.getByRole("dialog", { name: "Connect to…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await toolbar.getByRole("button", { name: "Outline", exact: true }).click();
  const outline = page.getByTestId("workspace-outline");
  await expect(outline.locator("[data-connection]").first()).toBeVisible();
  await expect(outline.getByRole("button", { name: "Remove access" }).first()).toBeVisible();
  await toolbar.getByRole("button", { name: "Outline", exact: true }).click();

  // Overview, annotations, outside pages one action away, reserved entries
  const strip = page.getByTestId("status-strip");
  for (const id of ["strip-tasks", "strip-approvals", "strip-machines"]) await expect(strip.getByTestId(id)).toBeVisible();
  await expect(toolbar.getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(toolbar.getByRole("link", { name: "Executions" })).toBeVisible();
  await expect(toolbar.getByRole("link", { name: /Audit trail/ })).toHaveCount(1); // the audit route exists since feature 001 US6

  expect(visited.filter((p) => LIST_PAGES.includes(p)), "no list page was opened").toEqual([]);
  void env;
});
