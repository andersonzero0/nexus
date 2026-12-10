import { expect, test, type Page } from "@playwright/test";
import { block, CSRF, listJson, resetPlatform, seedAgent, seedEnvironment, seedGrant, seedProvider, signIn } from "./helpers.ts";

// Spec 002 US9: open a machine or an agent right on the canvas (quickstart R9).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000, viewport: { width: 1440, height: 1100 } });

interface Tool { key: string; resourceType: string | null; kind: string }
interface Approval { id: string; executionId: string }

const envName = `Panel ${Date.now().toString(36)}`;
const agentName = "Panel agent";
let envId = "";
let agentId = "";
let desktopId = "";

const viewport = async (page: Page): Promise<{ x: number; y: number; zoom: number }> => {
  await page.waitForTimeout(500);
  return page.evaluate(() => (JSON.parse(localStorage.getItem("nexus.workspace.v1") ?? "{}") as { viewport: { x: number; y: number; zoom: number } }).viewport);
};
const pendingApprovals = (page: Page): Promise<Approval[]> => listJson<Approval>(page.request, "/approvals?status=pending");

/** Gives the agent a task from its card (the card's own button and the shared task dialog). */
async function giveTask(page: Page): Promise<void> {
  const card = page.getByRole("complementary", { name: `Agent: ${agentName}` });
  await card.getByRole("button", { name: "Give a task" }).click();
  const dialog = page.getByRole("dialog", { name: /Run a task with/ });
  await dialog.getByLabel("Task").fill("script:approval-click probe");
  await dialog.getByRole("button", { name: "Run task" }).click();
  await expect(card.getByTestId("task-started")).toBeVisible();
}

test("setup: a running machine, an agent that can use its desktop, and an approval policy for input", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Panel scripted");
  envId = (await seedEnvironment(page.request, envName)).id;
  const tools = await listJson<Tool>(page.request, "/tools");
  agentId = (await seedAgent(page.request, agentName, provider.id, tools.filter((t) => t.kind === "resource" && t.resourceType === "desktop").map((t) => t.key))).id;
  desktopId = (await listJson<{ id: string; type: string }>(page.request, "/resources")).find((r) => r.type === "desktop")?.id ?? "";
  await seedGrant(page.request, agentId, desktopId, ["desktop.view", "desktop.input"]);
  const policy = await page.request.post("/api/approval-policies", { data: { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true }, headers: CSRF });
  expect([200, 201, 409]).toContain(policy.status());
});

test("block facts, then a task given from the agent card is followed live; the machine opens on its screen in one action and shows who is using what", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.goto("/map");
  await page.getByRole("button", { name: "Fit everything" }).click();
  const agent = block(page, "agent", agentName);
  await expect(agent).toContainText("Model");
  await expect(agent).toContainText("Effort");
  await expect(agent).toContainText("enabled");
  const machine = block(page, "environment", envName);
  await expect(machine).toContainText("System");
  await expect(machine).toContainText("1 core");
  await expect(machine).toContainText("2 GB");
  await expect(machine.getByTestId("port-resource")).toHaveCount(4);

  await agent.getByRole("button", { name: `Open ${agentName}` }).click();
  await giveTask(page);
  const card = page.getByRole("complementary", { name: `Agent: ${agentName}` });
  await expect(card.getByTestId("agent-task").first()).toBeVisible({ timeout: 15_000 });
  await expect(agent.getByTestId("agent-activity")).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await pendingApprovals(page)).length, { timeout: 90_000 }).toBeGreaterThan(0);
  await expect(card.getByTestId("agent-conversation")).toContainText("New conversation");

  // opening the machine is ONE action and lands on the live view (or its screenshot fallback)
  const before = await viewport(page);
  await machine.getByRole("button", { name: `Open ${envName}` }).click();
  const panel = page.getByRole("complementary", { name: `Machine: ${envName}` });
  await expect(panel.getByTestId("live-view").or(panel.getByTestId("screenshot-fallback"))).toBeVisible({ timeout: 30_000 });
  expect(await viewport(page)).toEqual(before);

  await panel.getByRole("tab", { name: "Activity" }).click();
  await expect(panel.getByTestId("machine-using")).toContainText(`${agentName} is using`, { timeout: 30_000 });
  await expect(panel.getByTestId("machine-steps")).toBeVisible();
  await expect(panel.getByRole("link", { name: "Open live monitor" })).toBeVisible();

  // decided once from the machine panel's "Waiting for you" list
  const waiting = panel.getByTestId("machine-waiting").getByTestId("approval-card");
  await expect(waiting).toHaveCount(1, { timeout: 15_000 });
  const tray = await page.getByTestId("home-approvals").getByTestId("approval-params").first().innerText();
  expect(await waiting.getByTestId("approval-params").innerText()).toBe(tray); // same masking as /approvals
  await waiting.getByRole("button", { name: "Approve" }).click();
  await expect.poll(async () => (await pendingApprovals(page)).length, { timeout: 30_000 }).toBe(0);
});

test("a second approval is decided from the agent card; take control and hand back; close leaves the canvas as it was; ?open= reopens the panel", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await page.goto("/map");
  await page.getByRole("button", { name: "Fit everything" }).click();
  const agent = block(page, "agent", agentName);
  const machine = block(page, "environment", envName);
  await agent.click();
  await agent.getByRole("button", { name: `Open ${agentName}` }).click();
  await giveTask(page);
  const card = page.getByRole("complementary", { name: `Agent: ${agentName}` });
  const waiting = card.getByTestId("agent-waiting").getByTestId("approval-card");
  await expect(waiting).toHaveCount(1, { timeout: 90_000 });
  await waiting.getByRole("button", { name: "Approve" }).click();
  await expect.poll(async () => (await pendingApprovals(page)).length, { timeout: 30_000 }).toBe(0);
  await expect(card.getByTestId("agent-task").first()).toHaveAttribute("data-state", /completed|running/, { timeout: 60_000 });
  await card.press("Escape");
  await expect(card).toBeHidden();

  // take control from the screen tab; the block says so, with a hand-back action, even with the panel closed
  await machine.getByRole("button", { name: `Open ${envName}` }).click();
  const panel = page.getByRole("complementary", { name: `Machine: ${envName}` });
  await panel.getByRole("button", { name: "Take control" }).click();
  await expect(panel.getByText("You are in control")).toBeVisible({ timeout: 20_000 });
  await panel.press("Escape");
  await expect(panel).toBeHidden();
  await expect(machine.getByTestId("control-banner")).toContainText("You are in control", { timeout: 15_000 });
  await machine.getByRole("button", { name: "Hand back to the agent" }).click();
  await expect(machine.getByTestId("control-banner")).toHaveCount(0, { timeout: 15_000 });
  const detail = (await (await page.request.get(`/api/resources/${desktopId}`)).json()) as { heldByUser: boolean };
  expect(detail.heldByUser).toBe(false);

  // close ⇒ same viewport and selection; reload with the param ⇒ the panel is back
  await machine.click();
  const before = await viewport(page);
  await machine.getByRole("button", { name: `Open ${envName}` }).click();
  await page.getByRole("complementary", { name: `Machine: ${envName}` }).press("Escape");
  expect(await viewport(page)).toEqual(before);
  await page.goto(`/?open=env:${envId}`);
  await expect(page.getByRole("complementary", { name: `Machine: ${envName}` })).toBeVisible();
});

test("stopping the machine with its panel open: the Screen tab says Stopped and offers Start", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await page.goto(`/?open=env:${envId}`);
  const panel = page.getByRole("complementary", { name: `Machine: ${envName}` });
  await expect(panel).toBeVisible();
  await panel.getByRole("tab", { name: "Details" }).click();
  await panel.getByRole("button", { name: `Stop ${envName}`, exact: true }).click();
  await panel.getByRole("tab", { name: "Screen" }).click();
  await expect(panel.getByTestId("machine-screen-off")).toContainText("Stopped", { timeout: 90_000 });
  await expect(panel.getByRole("button", { name: `Start ${envName}`, exact: true })).toBeVisible();
  await panel.getByRole("button", { name: `Start ${envName}`, exact: true }).click();
  await expect(panel.getByTestId("live-view").or(panel.getByTestId("screenshot-fallback"))).toBeVisible({ timeout: 180_000 });
});
