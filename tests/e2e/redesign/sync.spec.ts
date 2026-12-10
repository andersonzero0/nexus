import { expect, test } from "@playwright/test";
import { block, CSRF, listJson, resetPlatform, seedAgent, seedEnvironment, seedGrant, seedProvider, signIn } from "./helpers.ts";

// Spec 002 SC-006: changes made elsewhere (new item, status change, approval request, permission change) appear on the canvas within 2 s
// in at least 95 % of cases. Each kind is sampled several times; at most 5 % of the samples may exceed 2 s (0 of 12 allowed to fail by a wide margin).
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000, viewport: { width: 1440, height: 1100 } });

const SAMPLES = 3;
const BUDGET_MS = 2_000;
const slow: string[] = [];
let agentId = "";
let desktopId = "";
let envId = "";
let providerId = "";

async function timed(label: string, until: () => Promise<void>): Promise<void> {
  const t0 = Date.now();
  await until();
  const ms = Date.now() - t0;
  if (ms > BUDGET_MS) slow.push(`${label}: ${String(ms)} ms`);
}

test("setup", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  await resetPlatform(page.request);
  providerId = (await seedProvider(page.request, "Sync scripted")).id;
  envId = (await seedEnvironment(page.request, "Sync machine")).id;
  const tools = await listJson<{ key: string; kind: string; resourceType: string | null }>(page.request, "/tools");
  agentId = (await seedAgent(page.request, "Sync agent", providerId, tools.filter((t) => t.kind === "resource" && t.resourceType === "desktop").map((t) => t.key))).id;
  desktopId = (await listJson<{ id: string; type: string }>(page.request, "/resources")).find((r) => r.type === "desktop")?.id ?? "";
  await page.request.post("/api/approval-policies", { data: { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true }, headers: CSRF });
});

test("new items, permission changes, status changes and approval requests reach the canvas within 2 s (95 %)", async ({ page, context }) => {
  test.setTimeout(420_000);
  await signIn(page);
  await page.goto("/map");
  await page.getByRole("button", { name: "Fit everything" }).click();
  await expect(block(page, "agent", "Sync agent")).toBeVisible();
  const other = await context.newPage();
  await other.goto("/agents");

  // a new item made elsewhere
  for (let i = 0; i < SAMPLES; i++) {
    const name = `Sampled ${String(i)}`;
    const t0 = Date.now();
    await seedAgent(other.request, name, providerId);
    await timed(`new agent #${String(i)}`, async () => {
      await expect(block(page, "agent", name)).toBeVisible({ timeout: 8_000 });
    });
    void t0;
  }

  // a permission change made elsewhere: the line appears, then disappears
  for (let i = 0; i < SAMPLES; i++) {
    const grant = await seedGrant(other.request, agentId, desktopId, ["desktop.view"]);
    await timed(`grant drawn #${String(i)}`, async () => {
      await expect(page.getByTestId("edge-connection")).toHaveCount(1, { timeout: 8_000 });
    });
    await other.request.delete(`/api/grants/${grant.id}`, { headers: CSRF });
    await timed(`grant removed #${String(i)}`, async () => {
      await expect(page.getByTestId("edge-connection")).toHaveCount(0, { timeout: 8_000 });
    });
  }

  // a status change made elsewhere: stopping the machine shows on its block
  await other.request.post(`/api/environments/${envId}/stop`, { headers: CSRF });
  await expect.poll(async () => (await listJson<{ id: string; status: string }>(other.request, "/environments")).find((e) => e.id === envId)?.status, { timeout: 60_000, intervals: [200] }).toBe("stopped");
  await timed("machine stopped", async () => { // measured from the moment the platform says it is stopped
    await expect(block(page, "environment", "Sync machine")).toContainText("stopped", { timeout: 8_000 });
  });
  await other.request.post(`/api/environments/${envId}/start`, { headers: CSRF });
  await expect(block(page, "environment", "Sync machine")).toContainText("running", { timeout: 180_000 });

  // an approval request: the pin shows within 2 s of the request existing
  await seedGrant(other.request, agentId, desktopId, ["desktop.view", "desktop.input"]);
  for (let i = 0; i < SAMPLES; i++) {
    const started = await other.request.post(`/api/agents/${agentId}/executions`, { data: { task: "script:approval-click probe" }, headers: CSRF });
    expect(started.ok(), await started.text()).toBe(true);
    await expect.poll(async () => (await listJson<unknown>(other.request, "/approvals?status=pending")).length, { timeout: 90_000 }).toBeGreaterThan(0);
    await timed(`approval pin #${String(i)}`, async () => {
      await expect(block(page, "agent", "Sync agent").getByTestId("approval-pin")).toBeVisible({ timeout: 8_000 });
    });
    for (const a of await listJson<{ id: string }>(other.request, "/approvals?status=pending")) await other.request.post(`/api/approvals/${a.id}/reject`, { data: {}, headers: CSRF });
    await expect(block(page, "agent", "Sync agent").getByTestId("approval-pin")).toBeHidden({ timeout: 15_000 });
  }

  const total = SAMPLES * 4 + 1;
  expect(slow.length / total, `samples over ${String(BUDGET_MS)} ms: ${slow.join("; ")}`).toBeLessThanOrEqual(0.05);
});
