import { expect, test, type Page } from "@playwright/test";
import { block, CSRF, expectNoAxeViolations, listJson, resetPlatform, seedAgent, seedEnvironment, seedGrant, seedProvider, signIn } from "./helpers.ts";

// Spec 002 US5: watch work and approve from the canvas (quickstart R5).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000, viewport: { width: 1440, height: 1100 } });

interface Tool { key: string; resourceType: string | null; kind: string }
interface Approval { id: string; status: string; paramsMasked: unknown }

const envName = `Live ${Date.now().toString(36)}`;
const agentName = "Live agent";
const sleepyName = "Sleepy agent";
let agentId = "";
let sleepyId = "";
let desktopId = "";
let executionId = "";

const pending = async (page: Page): Promise<Approval[]> => listJson<Approval>(page.request, "/approvals?status=pending");
const viewport = async (page: Page): Promise<{ x: number; y: number; zoom: number }> => {
  await page.waitForTimeout(500);
  return page.evaluate(() => (JSON.parse(localStorage.getItem("nexus.workspace.v1") ?? "{}") as { viewport: { x: number; y: number; zoom: number } }).viewport);
};
const pinBox = async (page: Page): Promise<{ width: number; height: number }> => {
  const box = await page.getByTestId("approval-pin").first().boundingBox();
  if (!box) throw new Error("no pin");
  return box;
};

test("setup: a running machine, an agent with the desktop and an approval policy, and a second agent with a slow task", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Live scripted");
  await seedEnvironment(page.request, envName);
  const tools = await listJson<Tool>(page.request, "/tools");
  agentId = (await seedAgent(page.request, agentName, provider.id, tools.filter((t) => t.kind === "resource" && t.resourceType === "desktop").map((t) => t.key))).id;
  sleepyId = (await seedAgent(page.request, sleepyName, provider.id, tools.filter((t) => t.key === "clock.now").map((t) => t.key))).id;
  desktopId = (await listJson<{ id: string; type: string }>(page.request, "/resources")).find((r) => r.type === "desktop")?.id ?? "";
  await seedGrant(page.request, agentId, desktopId, ["desktop.view", "desktop.input"]);
  const policy = await page.request.post("/api/approval-policies", { data: { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true }, headers: CSRF });
  expect([200, 201, 409]).toContain(policy.status());
});

test("an approval appears as a pin on the agent and the port within 2 s, the agent shows its activity, the port is in use, the line is busy; the pin keeps its size when zoomed out", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.goto("/map");
  await expect(block(page, "agent", agentName)).toBeVisible();
  const started = await page.request.post(`/api/agents/${agentId}/executions`, { data: { task: "script:approval-click probe" }, headers: CSRF });
  expect(started.ok(), await started.text()).toBe(true);
  executionId = ((await started.json()) as { executionId: string }).executionId;
  await expect.poll(async () => (await pending(page)).length, { timeout: 90_000 }).toBe(1);

  const agent = block(page, "agent", agentName);
  await page.getByRole("button", { name: "Fit everything" }).click();
  await page.waitForTimeout(500);
  await expect(agent.getByTestId("approval-pin")).toBeVisible({ timeout: 2_500 });
  const port = page.locator(`[data-testid="port-resource"][data-id="${desktopId}"]`);
  await expect(port.getByTestId("approval-pin")).toBeVisible({ timeout: 2_500 });
  await expect(agent.getByTestId("agent-activity")).toContainText("Waiting for approval");
  await expect(port).toHaveAttribute("data-in-use", "true");
  await expect(page.getByTestId("edge-connection").first()).toHaveAttribute("data-state", "busy");
  await expect(agent.getByTestId("approval-pin")).toHaveAccessibleName(/^Approval needed: desktop\.mouse by Live agent/);

  // the pin keeps a readable on-screen size at the minimum zoom (overview) and after "Fit everything"
  expect((await pinBox(page)).width).toBeGreaterThanOrEqual(23.5);
  for (let i = 0; i < 8; i++) await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(page.getByTestId("workspace-canvas")).toHaveAttribute("data-zoom", "low");
  const small = await pinBox(page);
  expect(small.width).toBeGreaterThanOrEqual(23.5);
  expect(small.height).toBeGreaterThanOrEqual(23.5);
  await page.getByRole("button", { name: "Fit everything" }).click();
  await page.waitForTimeout(500);
  expect((await pinBox(page)).width).toBeGreaterThanOrEqual(23.5);
  await expectNoAxeViolations(page);
});

test("while the workspace is out of date the pin shows but cannot decide; once it is up to date again approving resumes the task and the marks clear", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  // the WebSocket is proxied by the test so it can be cut and restored (the real server keeps running)
  let allow = true;
  const sockets: Array<{ close: () => void }> = [];
  await page.routeWebSocket(/\/api\/ws/, (ws) => {
    if (!allow) {
      void ws.close();
      return;
    }
    ws.connectToServer();
    sockets.push(ws);
  });
  await page.goto("/map");
  await page.getByRole("button", { name: "Fit everything" }).click();
  const agent = block(page, "agent", agentName);
  await expect(agent.getByTestId("approval-pin")).toBeVisible();

  allow = false;
  for (const s of sockets) s.close();
  await expect(page.getByTestId("workspace-stale")).toBeVisible({ timeout: 30_000 });
  await agent.getByTestId("approval-pin").click();
  const popover = page.getByRole("dialog", { name: /Approval needed: desktop\.mouse/ });
  await expect(popover).toBeVisible();
  await expect(popover.getByRole("button", { name: "Approve" })).toBeDisabled();
  await expect(popover.getByRole("button", { name: "Reject" })).toBeDisabled();
  allow = true;
  await expect(page.getByTestId("workspace-stale")).toBeHidden({ timeout: 60_000 });
  await expect(popover.getByRole("button", { name: "Approve" })).toBeEnabled();

  // same card, same masked parameters as the approvals tray
  const mine = (await pending(page)).find((a) => (a as Approval & { executionId?: string }).executionId === executionId);
  const onCanvas = await popover.locator(`[data-approval-id="${mine?.id ?? ""}"]`).getByTestId("approval-params").innerText();
  const inTray = await page.getByTestId("home-approvals").locator(`[data-approval-id="${mine?.id ?? ""}"]`).getByTestId("approval-params").innerText();
  expect(onCanvas).toBe(inTray);
  await popover.getByRole("button", { name: "Approve" }).click();
  await expect(agent.getByTestId("approval-pin")).toBeHidden({ timeout: 10_000 });
  await expect.poll(async () => ((await (await page.request.get(`/api/executions/${executionId}`)).json()) as { state: string }).state, { timeout: 90_000 }).toBe("completed");
  await expect(agent.getByTestId("agent-activity")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator(`[data-testid="port-resource"][data-id="${desktopId}"]`)).not.toHaveAttribute("data-in-use", "true");
  await expect(page.getByTestId("edge-connection").first()).toHaveAttribute("data-state", "active");
});

test("pause then resume a running task from the activity line; opening the task reaches the live monitor and 'Back to workspace' returns to the same viewport", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.goto("/map");
  const started = await page.request.post(`/api/agents/${sleepyId}/executions`, { data: { task: "script:long-running wait a while" }, headers: CSRF });
  expect(started.ok(), await started.text()).toBe(true);
  const { executionId: id } = (await started.json()) as { executionId: string };
  const sleepy = block(page, "agent", sleepyName);
  await expect(sleepy.getByTestId("agent-activity")).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => ((await (await page.request.get(`/api/executions/${id}`)).json()) as { state: string }).state, { timeout: 30_000 }).toBe("running");

  await sleepy.getByRole("button", { name: "Task actions" }).click();
  await page.getByRole("menuitem", { name: "Pause" }).click();
  await expect.poll(async () => ((await (await page.request.get(`/api/executions/${id}`)).json()) as { pauseRequestedAt: string | null }).pauseRequestedAt, { timeout: 10_000 }).not.toBeNull();
  await sleepy.getByRole("button", { name: "Task actions" }).click();
  const resume = page.getByRole("menuitem", { name: /Resume|Keep running/ });
  await expect(resume).toBeVisible({ timeout: 10_000 }); // the pause is asked for, so the menu now offers to undo it
  await expect(page.getByRole("menuitem", { name: "Pause" })).toHaveCount(0);
  await resume.click();
  await expect.poll(async () => ((await (await page.request.get(`/api/executions/${id}`)).json()) as { pauseRequestedAt: string | null }).pauseRequestedAt, { timeout: 10_000 }).toBeNull();

  const before = await viewport(page);
  await sleepy.getByTestId("agent-activity").getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/executions/${id}$`));
  await page.getByTestId("back-to-workspace").click();
  await expect(page.getByTestId("workspace-canvas")).toBeVisible();
  expect(await viewport(page)).toEqual(before);
  await block(page, "agent", sleepyName).getByRole("button", { name: "Task actions" }).click();
  await page.getByRole("menuitem", { name: "Cancel task" }).click();
  await expect.poll(async () => ((await (await page.request.get(`/api/executions/${id}`)).json()) as { state: string }).state, { timeout: 60_000 }).toMatch(/cancelled|completed/);
});
