import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { E2E_DB_NAME, POSTGRES_CONTAINER } from "./env.ts";
import { expectNoAxeViolations, resetPlatform, seedAgent, seedProvider, signIn, CSRF } from "./redesign/helpers.ts";

/**
 * V7 (Story 7, SC-012, SC-013): the overview next to the canvas. Empty states on a fresh platform, live updates without a
 * reload, a pending approval and a running task each reachable in ONE interaction, keyboard-only, 1366–2560 px, axe.
 */
test.use({ actionTimeout: 15_000 });

const sql = (query: string): string => execFileSync("docker", ["exec", POSTGRES_CONTAINER, "psql", "-U", "nexus", "-d", E2E_DB_NAME, "-t", "-A", "-v", "ON_ERROR_STOP=1", "-c", query], { encoding: "utf8" }).trim();
const toolbar = (page: Page) => page.getByTestId("canvas-toolbar");
const overview = (page: Page) => page.getByTestId("overview-panel");
const metric = (page: Page, id: string) => page.getByTestId(`metric-${id}`).locator("dd").first();

async function submit(page: Page, agentId: string, task: string): Promise<string> {
  const res = await page.request.post(`/api/agents/${agentId}/executions`, { data: { task }, headers: CSRF });
  expect(res.status()).toBe(202);
  return ((await res.json()) as { executionId: string }).executionId;
}

test("V7: overview — empty states, live updates, one-step access, keyboard, widths, axe", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await resetPlatform(page.request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/map");

  // ---- 1. fresh platform: every section explains itself ---------------------------------------------------------------
  await toolbar(page).getByRole("button", { name: "Overview" }).click();
  await expect(overview(page)).toBeVisible();
  await expect(page).toHaveURL(/open=overview/);
  for (const s of ["approvals", "active", "recent", "environments", "resources", "agents", "events"]) await expect(page.getByTestId(`empty-${s}`)).toBeVisible();
  await expect(metric(page, "executions24h")).toHaveText("0");
  await expect(metric(page, "success")).toHaveText("—");
  await expect(metric(page, "active")).toHaveText("0");
  await expect(page.getByTestId("run-disabled-reason")).toContainText("create an agent");
  await expectNoAxeViolations(page);

  // ---- 2. live: a task starts and the panel changes without a reload ---------------------------------------------------
  const suffix = Date.now().toString(36);
  const provider = await seedProvider(page.request, `Overview ${suffix}`);
  const agent = await seedAgent(page.request, `Overview agent ${suffix}`, provider.id, ["clock.now", "calculator.evaluate"]);
  await expect(page.getByTestId("ov-agents")).toContainText("1 in total", { timeout: 15_000 });
  const running = await submit(page, agent.id, "script:long-running overview");
  await expect(metric(page, "active")).toHaveText("1", { timeout: 15_000 });
  await expect(metric(page, "executions24h")).toHaveText("1");
  const activeRow = page.getByTestId("ov-active").getByRole("listitem").filter({ hasText: `Overview agent ${suffix}` });
  await expect(activeRow).toBeVisible();
  await expect(page.getByTestId("empty-active")).toHaveCount(0);

  // ---- 3. one interaction reaches the live view of the running task (SC-013) --------------------------------------------
  await activeRow.getByTestId("ov-open-monitor").click();
  await expect(page).toHaveURL(new RegExp(`/executions/${running}$`));
  await expect(page.getByTestId("execution-status")).toBeVisible();

  // ---- 4. a pending approval is highlighted and one click from the decision (SC-013) ----------------------------------
  const step = sql(`SELECT id FROM nexus.execution_steps WHERE execution_id = '${running}' ORDER BY index LIMIT 1`);
  expect(step).toMatch(/^[0-9a-f-]{36}$/);
  const inv = sql(`INSERT INTO nexus.tool_invocations (id, execution_id, step_id, tool_call_id, idempotency_key, tool_key, params, status) VALUES (gen_random_uuid(), '${running}', '${step}', 'ov1', '${running}:ov1', 'clock.now', '{}'::jsonb, 'awaiting_approval') RETURNING id`).split("\n")[0] ?? "";
  sql(`INSERT INTO nexus.approval_requests (id, owner_id, execution_id, agent_id, tool_invocation_id, capability_key, operation, params_masked, status) SELECT gen_random_uuid(), owner_id, id, agent_id, '${inv}', 'clock.read', 'clock.now', '{}'::jsonb, 'pending' FROM nexus.executions WHERE id = '${running}'`);
  await page.goto("/map?open=overview");
  await expect(overview(page)).toBeVisible();
  const pending = page.getByTestId("ov-pending");
  await expect(pending).toContainText("clock.now");
  await expect(metric(page, "active")).toHaveText("1");
  await expect(page.getByTestId("review-approvals")).toContainText("Review 1 waiting approval");
  await pending.getByTestId("ov-open-approval").click();
  await expect(page).toHaveURL(new RegExp(`/executions/${running}$`));

  // ---- 5. keyboard only: open the panel, reach a quick action, close with Escape ---------------------------------------
  await page.goto("/map");
  await toolbar(page).getByRole("button", { name: "Overview" }).focus();
  await page.keyboard.press("Enter");
  await expect(overview(page)).toBeVisible();
  await expect(overview(page)).toBeFocused();
  const createAgent = overview(page).getByRole("button", { name: "Create an agent" });
  for (let i = 0; i < 12 && !(await createAgent.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(createAgent).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("quick-agent").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/map?open=overview");
  await expect(overview(page)).toBeVisible();
  await overview(page).focus();
  await page.keyboard.press("Escape");
  await expect(overview(page)).toHaveCount(0);

  // ---- 6. widths 1366 – 2560: nothing overflows, no accessibility violations --------------------------------------------
  for (const [width, height] of [[1366, 768], [1920, 1080], [2560, 1440]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/map?open=overview");
    await expect(overview(page)).toBeVisible();
    const overflow = await overview(page).evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow, `overview overflows horizontally at ${String(width)} px`).toBeLessThanOrEqual(1);
    await expectNoAxeViolations(page);
  }

  // ---- 7. the numbers follow the work: cancel it, success rate stays "—" (cancelled does not count), nothing running --------
  await page.setViewportSize({ width: 1440, height: 900 });
  sql(`UPDATE nexus.approval_requests SET status = 'rejected', decided_at = now() WHERE execution_id = '${running}'`);
  const cancel = await page.request.post(`/api/executions/${running}/cancel`, { headers: CSRF });
  expect(cancel.status()).toBe(202);
  await page.goto("/map?open=overview");
  await expect(metric(page, "active")).toHaveText("0", { timeout: 15_000 });
  await expect(metric(page, "success")).toHaveText("—");
  await expect(page.getByTestId("empty-active")).toBeVisible();
  await expect(page.getByTestId("ov-events")).toContainText("Cancelled");
  await resetPlatform(page.request);
});
