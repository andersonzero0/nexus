import { expect, test, type Page } from "@playwright/test";
import { block, CSRF, expectNoAxeViolations, listJson, resetPlatform, seedAgent, seedGrant, seedProvider, signIn } from "./helpers.ts";

// Spec 002 US4: run a machine right from its block (quickstart R4).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

interface Tool { key: string; resourceType: string | null; kind: string }
interface Env { id: string; name: string; status: string }

const envName = `Lab ${Date.now().toString(36)}`;
const agentName = "Lab agent";
let envId = "";
let agentId = "";
let executionId = "";

const statusOf = async (page: Page, id: string): Promise<string | undefined> => (await listJson<Env>(page.request, "/environments")).find((e) => e.id === id)?.status;

test("a machine block goes creating → running and shows its CPU and memory", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await resetPlatform(page.request);
  const templates = await listJson<{ id: string; key: string }>(page.request, "/environment-templates");
  const template = templates.find((t) => t.key === "linux-desktop") ?? templates[0];
  await page.goto("/map");
  const created = await page.request.post("/api/environments", { data: { name: envName, templateId: template?.id, cpuCores: 1, memoryMb: 2048, startNow: true }, headers: CSRF });
  expect(created.ok()).toBe(true);
  envId = ((await created.json()) as { id: string }).id;
  const machine = block(page, "environment", envName);
  await expect(machine).toBeVisible({ timeout: 15_000 });
  await expect(machine).toContainText(/creating|starting|running/i);
  await expect(machine).toContainText("running", { timeout: 180_000 });
  await expect(machine).toContainText("1 core");
  await expect(machine).toContainText("2 GB");
  await expect(machine).toContainText(/% CPU/, { timeout: 60_000 }); // live use arrives; before that it says "unavailable", never 0
  await expect(machine.getByRole("group", { name: `Actions for ${envName}` }).getByRole("button", { name: `Stop ${envName}`, exact: true })).toBeVisible();
  await expect(machine.getByRole("button", { name: `Start ${envName}`, exact: true })).toHaveCount(0); // Start is only offered when stopped or failed
});

test("Stop from the block while a task waits for approval: the confirmation lists the task; Cancel changes nothing; Confirm stops; Start brings it back", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  const provider = await seedProvider(page.request, "Env scripted");
  const tools = (await listJson<Tool>(page.request, "/tools")).filter((t) => t.kind === "resource" && t.resourceType === "desktop").map((t) => t.key);
  agentId = (await seedAgent(page.request, agentName, provider.id, tools)).id;
  const desktop = (await listJson<{ id: string; type: string }>(page.request, "/resources")).find((r) => r.type === "desktop");
  await seedGrant(page.request, agentId, desktop?.id ?? "", ["desktop.view", "desktop.input"]);
  const policy = await page.request.post("/api/approval-policies", { data: { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true }, headers: CSRF });
  expect([200, 201, 409]).toContain(policy.status());
  const started = await page.request.post(`/api/agents/${agentId}/executions`, { data: { task: "script:approval-click probe" }, headers: CSRF });
  expect(started.ok(), await started.text()).toBe(true);
  executionId = ((await started.json()) as { executionId: string }).executionId;
  await expect.poll(async () => ((await (await page.request.get(`/api/executions/${executionId}`)).json()) as { state: string }).state, { timeout: 90_000 }).toBe("waiting_for_approval");

  await page.goto("/map");
  const machine = block(page, "environment", envName);
  await expect(machine).toContainText(`Used by ${agentName}`, { timeout: 30_000 });
  await machine.getByRole("button", { name: `Stop ${envName}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Stop this environment?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("affected-executions")).toContainText(agentName);
  await expectNoAxeViolations(page);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(await statusOf(page, envId)).toBe("running");
  await expect(machine).toContainText("running");

  await machine.getByRole("button", { name: `Stop ${envName}`, exact: true }).click();
  await page.getByRole("dialog", { name: "Stop this environment?" }).getByRole("button", { name: "Stop anyway" }).click();
  await expect(machine).toContainText("stopped", { timeout: 90_000 });
  await expect(machine.getByRole("button", { name: `Start ${envName}`, exact: true })).toBeVisible();
  await expect(machine.getByRole("button", { name: `Stop ${envName}`, exact: true })).toHaveCount(0);

  await machine.getByRole("button", { name: `Start ${envName}`, exact: true }).click();
  await expect(machine).toContainText("running", { timeout: 180_000 });
});

test("Edit from the block: the new name shows on the block; Delete lists the agents losing access, then the block, its ports and its lines go while the agent stays", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await page.goto("/map");
  const machine = block(page, "environment", envName);
  await expect(machine.getByTestId("port-resource").first()).toBeVisible();
  await expect(page.getByTestId("edge-connection")).toHaveCount(1);

  await machine.getByRole("button", { name: `Edit ${envName}` }).click();
  const edit = page.getByRole("dialog", { name: `Edit ${envName}` });
  await edit.getByLabel(/^Name\b/).fill(`${envName} 2`);
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(block(page, "environment", `${envName} 2`)).toBeVisible();

  const renamed = block(page, "environment", `${envName} 2`);
  await renamed.getByRole("button", { name: `Delete ${envName} 2` }).click();
  const warn = page.getByRole("dialog", { name: `Delete ${envName} 2?` });
  await expect(warn.getByTestId("agents-losing-access")).toContainText(agentName);
  await warn.getByRole("button", { name: "Delete environment" }).click();
  // the task is still live, so the server asks once more and lists it
  const strong = page.getByRole("dialog", { name: "Delete this environment?" });
  await expect(strong).toBeVisible({ timeout: 15_000 });
  await expect(strong.getByTestId("affected-executions")).toContainText(agentName);
  await strong.getByRole("button", { name: "Delete anyway" }).click();
  await expect(block(page, "environment", `${envName} 2`)).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId("port-resource")).toHaveCount(0);
  await expect(page.getByTestId("edge-connection")).toHaveCount(0);
  await expect(block(page, "agent", agentName)).toBeVisible();
  expect(await listJson<unknown>(page.request, "/grants?active=true")).toHaveLength(0);
});

test("a machine the host cannot hold fails IN PLACE with a readable reason, and offers Edit and Delete", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const templates = await listJson<{ id: string; key: string }>(page.request, "/environment-templates");
  const template = templates.find((t) => t.key === "linux-desktop") ?? templates[0];
  await page.goto("/map");
  const created = await page.request.post("/api/environments", { data: { name: "Too big", templateId: template?.id, cpuCores: 8, memoryMb: 16384, startNow: true }, headers: CSRF });
  expect(created.ok()).toBe(true);
  const machine = block(page, "environment", "Too big");
  await expect(machine).toContainText("failed", { timeout: 60_000 });
  await expect(machine.getByTestId("machine-failure")).toContainText("Not enough capacity");
  await expect(machine.getByRole("button", { name: "Edit Too big" })).toBeVisible();
  await expect(machine.getByRole("button", { name: "Delete Too big" })).toBeVisible();
  await expect(machine.getByRole("button", { name: "Start Too big", exact: true })).toBeVisible();
  await expectNoAxeViolations(page);
});
