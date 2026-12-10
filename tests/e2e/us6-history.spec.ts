import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { E2E_DB_NAME, POSTGRES_CONTAINER } from "./env.ts";
import { goTo } from "./nav.ts";

const PASSPHRASE = process.env["NEXUS_E2E_PASSPHRASE"] ?? "e2e-local-passphrase-123";
test.use({ actionTimeout: 15_000 });

async function signIn(page: Page): Promise<void> {
  await page.goto("/");
  const field = page.getByLabel("Passphrase");
  await field.waitFor();
  await field.fill(PASSPHRASE);
  await page.getByRole("button", { name: /continue|create|sign in|set up|start/i }).click();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
}

async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).exclude("[data-live-announcer]").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help} -> ${v.nodes.map((n) => `${n.target.join(" ")} ${n.html.slice(0, 200)} ${(n.failureSummary ?? "").slice(0, 160)}`).join(" | ")}`)).toEqual([]);
}

/** The signed-in browser session drives the API directly for set-up that is not under test. */
async function api<T>(page: Page, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const origin = new URL(page.url()).origin;
  const res = await page.request.fetch(`${origin}/api${path}`, { method, headers: { "x-nexus-csrf": "1", origin, "content-type": "application/json" }, ...(body === undefined ? {} : { data: JSON.stringify(body) }) });
  if (!res.ok()) throw new Error(`${method} ${path} -> ${String(res.status())} ${await res.text()}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const sql = (query: string): string => execFileSync("docker", ["exec", POSTGRES_CONTAINER, "psql", "-U", "nexus", "-d", E2E_DB_NAME, "-t", "-A", "-v", "ON_ERROR_STOP=1", "-c", query], { encoding: "utf8" }).trim();

async function waitState(page: Page, id: string, states: string[], ms = 60_000): Promise<string> {
  const deadline = Date.now() + ms;
  let last = "";
  while (Date.now() < deadline) {
    last = (await api<{ state: string }>(page, "GET", `/executions/${id}`)).state;
    if (states.includes(last)) return last;
    await page.waitForTimeout(400);
  }
  throw new Error(`execution ${id} stayed ${last}, wanted ${states.join("|")}`);
}

const submit = async (page: Page, agentId: string, task: string): Promise<string> => (await api<{ executionId: string }>(page, "POST", `/agents/${agentId}/executions`, { task })).executionId;
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "Main" }).getByRole("link", { name });
const rows = (page: Page) => page.getByRole("list", { name: "Executions" }).getByRole("listitem");
const filters = (page: Page) => page.getByRole("form", { name: "Filter executions" });

test("V6: filters, failed-run diagnosis, interrupted view, model-call inspection, retention settings, deletion, audit", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page);
  const suffix = Date.now().toString(36);

  // ---- set-up: one provider, two agents (B may take only one step, so it fails), four finished runs ----------------------
  const provider = await api<{ id: string }>(page, "POST", "/providers", { kind: "scripted", label: `History ${suffix}` });
  const agentA = await api<{ id: string }>(page, "POST", "/agents", { name: `History A ${suffix}`, instructions: "test", providerCredentialId: provider.id, modelId: "scripted-1", toolKeys: ["clock.now", "calculator.evaluate"] });
  const agentB = await api<{ id: string }>(page, "POST", "/agents", { name: `History B ${suffix}`, instructions: "test", providerCredentialId: provider.id, modelId: "scripted-1", toolKeys: ["clock.now", "calculator.evaluate"], limits: { maxSteps: 1 } });
  const nameA = `History A ${suffix}`;
  const nameB = `History B ${suffix}`;

  const completed = await submit(page, agentA.id, "What is 17% of 2340, and what time is it?");
  await waitState(page, completed, ["completed"]);
  const failed = await submit(page, agentB.id, "What is 17% of 2340, and what time is it?");
  await waitState(page, failed, ["failed"]);
  const cancelled = await submit(page, agentA.id, "script:long-running cancel me");
  await waitState(page, cancelled, ["running"]);
  await api(page, "POST", `/executions/${cancelled}/cancel`);
  await waitState(page, cancelled, ["cancelled"]);

  // a run whose runner and platform died: the runner's lease runs out with one tool call in flight
  const dying = await submit(page, agentA.id, "script:long-running die");
  await waitState(page, dying, ["running"]);
  const stepId = sql(`SELECT id FROM nexus.execution_steps WHERE execution_id = '${dying}' ORDER BY index LIMIT 1`);
  expect(stepId).toMatch(/^[0-9a-f-]{36}$/);
  sql(`INSERT INTO nexus.tool_invocations (id, execution_id, step_id, tool_call_id, idempotency_key, tool_key, params, status, decision, started_at) VALUES (gen_random_uuid(), '${dying}', '${stepId}', 'dead1', '${dying}:dead1', 'clock.now', '{}'::jsonb, 'executing', 'allowed', now())`);
  sql(`UPDATE nexus.executions SET runner_id = 'dead-runner', runner_lease_expires_at = now() - interval '1 minute' WHERE id = '${dying}'`);
  await waitState(page, dying, ["interrupted"], 40_000);

  // ---- 1. history list: status badges tell the endings apart, filters narrow it ---------------------------------------
  await goTo(page, "Executions");
  await expect(page.getByRole("heading", { name: "Executions", level: 1 })).toBeVisible();
  await filters(page).getByLabel("Agent").selectOption({ label: nameA });
  await expect(rows(page)).toHaveCount(3);
  for (const status of ["completed", "cancelled", "interrupted"]) {
    await expect(rows(page).filter({ hasText: status })).toHaveCount(1);
  }
  await expect(rows(page).filter({ hasText: nameB })).toHaveCount(0);
  await expectNoAxeViolations(page);

  await filters(page).getByLabel("Status").selectOption({ label: "interrupted" });
  await expect(rows(page)).toHaveCount(1);
  await filters(page).getByLabel("Agent").selectOption({ label: nameB });
  await expect(page.getByText("No executions match these filters")).toBeVisible();
  await filters(page).getByLabel("Status").selectOption({ label: "failed" });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("failed");

  // date range: tomorrow onwards holds nothing; today holds the run
  const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA");
  await filters(page).getByLabel("From", { exact: true }).fill(day(1));
  await expect(page.getByText("No executions match these filters")).toBeVisible();
  await filters(page).getByLabel("From", { exact: true }).fill(day(0));
  await filters(page).getByLabel("To", { exact: true }).fill(day(0));
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(filters(page).getByLabel("Agent")).toHaveValue("");

  // ---- 2. a failed run explains itself without raw logs --------------------------------------------------------------
  await page.goto(`/executions/${failed}`);
  await expect(page.getByTestId("execution-status")).toContainText("failed");
  await expect(page.getByRole("alert").filter({ hasText: "LIMIT_REACHED" })).toBeVisible();
  const details = page.getByTestId("execution-details");
  await expect(details.getByRole("list", { name: "Steps" }).getByRole("listitem")).toHaveCount(1);
  await expect(details.getByTestId("usage")).toContainText("Estimated cost");
  await expect(details.getByText("No tool calls")).toBeVisible();
  await expectNoAxeViolations(page);

  // ---- 3. model-call inspection (request/response/tokens, redacted) --------------------------------------------------
  await details.getByRole("button", { name: "Inspect model call of step 1" }).click();
  const call = page.getByRole("dialog", { name: "Model call · step 1" });
  await expect(call.getByTestId("model-call")).toContainText("scripted");
  await expect(call.getByTestId("model-call")).toContainText("tokens");
  await expect(call.getByTestId("model-call")).toContainText("[REDACTED]");
  await expectNoAxeViolations(page);
  await call.getByRole("button", { name: "Close" }).click();

  // ---- 4. a completed run: tool calls with results and the full output -----------------------------------------------
  await page.goto(`/executions/${completed}`);
  const done = page.getByTestId("execution-details");
  await expect(done.getByTestId("tool-call")).toHaveCount(2);
  await expect(done.getByTestId("tool-call").filter({ hasText: "calculator.evaluate" })).toContainText("succeeded");
  await done.getByRole("button", { name: "Full output of calculator.evaluate" }).click();
  await expect(page.getByTestId("tool-output")).toContainText("397.8");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

  // ---- 5. restart recovery view: interrupted, events intact, the call in flight is "outcome unknown", nothing re-run ----
  await page.goto(`/executions/${dying}`);
  await expect(page.getByTestId("execution-status")).toContainText("interrupted");
  await expect(page.getByTestId("interrupted-note")).toContainText("Nothing was run a second time");
  const unknown = page.getByTestId("tool-call").filter({ hasText: "clock.now" });
  await expect(unknown).toHaveAttribute("data-status", "outcome_unknown");
  await expect(unknown).toContainText("outcome unknown");
  await expect(unknown).toContainText("It was not run again");
  await expect(page.getByTestId("timeline").locator('[data-type="tool.outcome_unknown"]')).toContainText("NOT run again");
  await expect(page.getByTestId("timeline").locator('[data-type="step.started"]').first()).toBeVisible();
  await expectNoAxeViolations(page);

  // ---- 6. settings: capture off hides stored model calls; retention fields persist --------------------------------------
  await nav(page, "Settings").click();
  const prefs = page.getByRole("form", { name: "Preferences" });
  await expect(prefs).toBeVisible();
  await expectNoAxeViolations(page);
  await prefs.getByRole("switch", { name: /Keep model calls/ }).uncheck();
  // "Keep forever" is on by default; unchecking it enables the number
  await prefs.getByRole("checkbox", { name: "Keep forever" }).uncheck();
  await prefs.getByLabel("Keep execution history in days").fill("30");
  await prefs.getByRole("button", { name: "Save preferences" }).click();
  await expect(page.getByText("Preferences saved")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("form", { name: "Preferences" }).getByLabel("Keep execution history in days")).toHaveValue("30");

  await page.goto(`/executions/${failed}`);
  await page.getByTestId("execution-details").getByRole("button", { name: "Inspect model call of step 1" }).click();
  await expect(page.getByTestId("capture-gone")).toContainText("not stored");
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();

  // put the defaults back so the other specs see a normal platform
  await nav(page, "Settings").click();
  const back = page.getByRole("form", { name: "Preferences" });
  await back.getByRole("switch", { name: /Keep model calls/ }).check();
  await back.getByRole("checkbox", { name: "Keep forever" }).check();
  await back.getByRole("button", { name: "Save preferences" }).click();
  await expect(page.getByText("Preferences saved")).toBeVisible();

  // ---- 7. deletion: history gone, the audit trail still says it happened ---------------------------------------------------
  await page.goto(`/executions/${cancelled}`);
  await page.getByRole("button", { name: "Delete this execution" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete this execution?" });
  await expect(confirm).toContainText("audit trail keeps a record");
  await confirm.getByRole("button", { name: "Delete execution" }).click();
  await expect(page).toHaveURL(/\/executions$/);
  await filters(page).getByLabel("Agent").selectOption({ label: nameA });
  await expect(rows(page)).toHaveCount(2);
  expect(sql(`SELECT count(*) FROM nexus.executions WHERE id = '${cancelled}'`)).toBe("0");
  expect(sql(`SELECT count(*) FROM nexus.audit_records WHERE execution_id = '${cancelled}' AND action = 'execution.submitted'`)).toBe("1");

  await goTo(page, "Audit");
  await expect(page.getByRole("heading", { name: "Audit", level: 1 })).toBeVisible();
  await page.getByRole("form", { name: "Filter audit records" }).getByLabel("Action").selectOption({ label: "Executions (submitted, cancelled, deleted)" });
  const deletedRow = page.getByTestId("audit-row").filter({ hasText: cancelled.slice(-8) }).filter({ hasText: "execution.deleted" });
  await expect(deletedRow).toBeVisible();
  await expect(page.getByTestId("audit-row").filter({ hasText: cancelled.slice(-8) }).filter({ hasText: "execution.submitted" })).toBeVisible();
  await expectNoAxeViolations(page);
});
