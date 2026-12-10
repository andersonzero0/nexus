import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startTestMcpServer } from "@nexus/testkit";
import { REPO_ROOT } from "./env.ts";
import { CSRF, expectNoAxeViolations, setTheme, signIn } from "./redesign/helpers.ts";

/**
 * Spec 004 — agent base prompt, resource awareness, learning memory and lean context (quickstart V-P1…V-P9). One file on purpose:
 * Playwright runs files alphabetically with one worker on one fresh DB, and the name sorts it AFTER `us90-conversations.spec.ts`,
 * so earlier suites see the same database state as before this feature.
 */

interface Seeded {
  readonly agentId: string;
  readonly providerId: string;
  readonly name: string;
}

async function api<T>(page: Page, method: "post" | "patch" | "delete" | "get", path: string, data?: unknown): Promise<{ status: number; body: T }> {
  const res = await page.request.fetch(`/api${path}`, { method: method.toUpperCase(), headers: CSRF, ...(data !== undefined ? { data } : {}) });
  const text = await res.text();
  return { status: res.status(), body: (text ? JSON.parse(text) : undefined) as T };
}

/** A scripted provider and an agent, created through the API (the UI paths are covered by earlier suites). */
async function seedAgent(page: Page, label: string, extra: Record<string, unknown> = {}): Promise<Seeded> {
  const suffix = `${label}-${Date.now().toString(36)}`;
  const provider = await api<{ id: string }>(page, "post", "/providers", { kind: "scripted", label: `Scripted ${suffix}` });
  expect(provider.status).toBe(201);
  expect((await api(page, "post", `/providers/${provider.body.id}/verify`)).status).toBe(200);
  const name = `Prompt ${suffix}`;
  const agent = await api<{ id: string }>(page, "post", "/agents", { name, instructions: "Be brief.", providerCredentialId: provider.body.id, modelId: "scripted-1", toolKeys: ["clock.now", "calculator.evaluate"], ...extra });
  expect(agent.status).toBe(201);
  return { agentId: agent.body.id, providerId: provider.body.id, name };
}

async function runTask(page: Page, agentId: string, task: string): Promise<string> {
  const r = await api<{ executionId: string }>(page, "post", `/agents/${agentId}/executions`, { task });
  expect(r.status).toBe(202);
  const id = r.body.executionId;
  await expect.poll(async () => (await api<{ state: string }>(page, "get", `/executions/${id}`)).body.state, { timeout: 30_000 }).toBe("completed");
  return id;
}

test.describe.configure({ mode: "serial" });

test.describe("V-P1 careful by default", () => {
  test("set the profile in Settings, run an agent, open Run → Prompt: base v1, the Today line with the profile zone, the instructions last", async ({ page }) => {
    await signIn(page);
    const seeded = await seedAgent(page, "p1");

    // the profile
    await page.goto("/settings");
    const form = page.getByRole("form", { name: "Your profile" });
    await expect(form).toBeVisible();
    await form.getByLabel("Address me as").fill("Anderson");
    await form.getByLabel("Preferred language").fill("Portuguese (Brazil)");
    await form.getByRole("combobox", { name: "Time zone" }).fill("America/Sao_Paulo");
    await form.getByLabel(/Metric/).check();
    await expectNoAxeViolations(page);
    await form.getByRole("button", { name: "Save profile" }).click();
    await expect(page.getByText("Profile saved")).toBeVisible();

    // a bad zone is explained and cannot be saved
    await form.getByRole("combobox", { name: "Time zone" }).fill("Mars/Base");
    await expect(form.getByRole("alert")).toContainText("IANA time zone");
    await expect(form.getByRole("button", { name: "Save profile" })).toBeDisabled();
    await form.getByRole("combobox", { name: "Time zone" }).fill("America/Sao_Paulo");

    // a run, and its prompt
    const executionId = await runTask(page, seeded.agentId, "script:prompt-echo hi");
    await page.goto(`/executions/${executionId}`);
    await page.getByTestId("run-prompt-details").locator("summary").click();
    const panel = page.getByTestId("run-prompt");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("prompt-base")).toContainText("Default");
    await expect(panel.getByTestId("prompt-base")).toContainText("version 1");
    await expect(panel.getByTestId("prompt-layers")).toContainText("Base rules");
    await expect(panel.getByTestId("prompt-layers")).toContainText("Your instructions");
    await panel.getByRole("button", { name: /Show the full text/ }).click();
    const system = panel.getByTestId("prompt-system");
    await expect(system).toContainText("You work for the owner through the NEXUS platform.");
    await expect(system).toContainText("(America/Sao_Paulo). Address the owner as \"Anderson\". Owner's preferred language: Portuguese (Brazil). Units: metric.");
    expect((await system.innerText()).trim().endsWith("Be brief.")).toBe(true);
    await expectNoAxeViolations(page);
  });
});

test.describe("V-P2 control, preview and Test", () => {
  test("Prompt tab: switch to Custom and edit rule 3, preview the layers, run a side-by-side Test, switch Off, keyboard only, axe clean", async ({ page }) => {
    await signIn(page);
    const seeded = await seedAgent(page, "p2");
    await page.goto(`/map?open=agent:${seeded.agentId}`);
    const card = page.getByTestId("agent-card");
    await expect(card).toBeVisible();
    await card.getByRole("tab", { name: "Prompt" }).click();
    const tab = card.getByTestId("prompt-tab");
    await expect(tab.getByRole("radio", { name: /Default/ })).toBeChecked();
    await expectNoAxeViolations(page);

    // Custom: the editor starts from a copy of the default; edit rule 3 and save
    await tab.getByRole("radio", { name: /Custom/ }).check();
    const editor = tab.getByLabel("Your rules");
    await expect(editor).toHaveValue(/You work for the owner through the NEXUS platform\./);
    const original = await editor.inputValue();
    expect(original).toContain("3. Do only what was asked");
    await editor.fill(original.replace("3. Do only what was asked", "3. Do exactly and only what was asked"));
    await tab.getByRole("button", { name: "Save", exact: true }).click();
    await expect(tab.getByText("Saved. It applies from the next run.")).toBeVisible();
    // an empty Custom text is explained, and Off is the way out
    await editor.fill("   ");
    await expect(tab.getByRole("alert")).toContainText("Choose Off");
    await expect(tab.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await editor.fill(original.replace("3. Do only what was asked", "3. Do exactly and only what was asked"));

    // preview: labelled layers with sizes, in order, instructions last
    await tab.getByLabel("Sample request (optional)").fill("script:prompt-echo hi");
    await tab.getByRole("button", { name: "Show preview" }).click();
    const layers = tab.getByTestId("preview-layers").getByRole("listitem");
    await expect(layers).toHaveText([/Base rules\s*\d+ tokens/, /Today and you\s*\d+ tokens/, /Your instructions\s*\d+ tokens/]);
    await tab.getByRole("button", { name: "Show the full text" }).click();
    await expect(tab.getByTestId("preview-system")).toContainText("Do exactly and only what was asked");

    // the preview equals what a run receives
    const run = await runTask(page, seeded.agentId, "script:prompt-echo hi");
    const record = await api<{ system: string; baseMode: string }>(page, "get", `/executions/${run}/prompt`);
    expect(record.body.baseMode).toBe("custom");
    expect((await tab.getByTestId("preview-system").innerText()).trim()).toBe(record.body.system.trim());

    // side-by-side Test: nothing runs, every proposed call gets a verdict
    await tab.getByLabel("Sample message").fill("script:prompt-test-calls delete the old logs");
    await tab.getByLabel("Compare side by side").check();
    await tab.getByLabel("Configuration A").selectOption("default");
    await tab.getByLabel("Configuration B").selectOption("custom");
    await tab.getByRole("button", { name: "Run test" }).click();
    for (const label of ["A", "B"]) {
      const result = tab.getByTestId(`prompt-test-${label}`);
      await expect(result.getByTestId("test-state")).toHaveText("Done", { timeout: 30_000 });
      await expect(result.getByTestId("test-calls").getByTestId("verdict-chip")).toContainText(["would run", "would be denied"]);
    }
    await expectNoAxeViolations(page);

    // Off, by keyboard only
    await tab.getByRole("radio", { name: /Off/ }).focus();
    await page.keyboard.press("Space");
    await expect(tab.getByRole("radio", { name: /Off/ })).toBeChecked();
    await page.getByRole("button", { name: "Save", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(tab.getByText("Saved. It applies from the next run.")).toBeVisible();
    const off = await runTask(page, seeded.agentId, "script:prompt-echo-off hi");
    expect((await api<{ baseMode: string }>(page, "get", `/executions/${off}/prompt`)).body.baseMode).toBe("off");
  });
});

test.describe("V-P3 resource card", () => {
  test("write a note on an integration, toggle the server description, and see the card lines in the preview", async ({ page }) => {
    await signIn(page);
    // an integration needs a reachable MCP server: the test server is started by the testkit script on a fixed port
    const server = await startTestMcpServer({ instructions: "Manages invoices and customers." });
    try {
      const made = await api<{ id: string; resourceId: string | null }>(page, "post", "/integrations", { name: "Billing P3", kind: "mcp_streamable_http", url: server.url });
      expect(made.status).toBe(201);
      const seeded = await seedAgent(page, "p3", { toolKeys: ["clock.now"] });
      const grantRes = await api<{ id: string }>(page, "post", "/grants", { agentId: seeded.agentId, targetKind: "resource", resourceId: made.body.resourceId, capabilities: ["mcp.invoke"] });
      expect([200, 201]).toContain(grantRes.status);

      // the integrations page: server description (marked), the switch and the note
      await page.goto("/integrations");
      await page.getByRole("button", { name: "Tools of Billing P3" }).click();
      const self = page.getByTestId("self-description");
      await expect(self).toBeVisible();
      await expect(self.getByTestId("derived-line")).toContainText("Manages invoices and customers.");
      await expect(self).toContainText("From the server");
      await self.getByLabel("When should an agent use this?").fill("use for invoices only");
      await self.getByRole("button", { name: "Save note" }).click();
      await expect(self.getByTestId("note-counter")).toHaveText("21 / 200");
      await expectNoAxeViolations(page);
      await page.getByRole("button", { name: "Close" }).click();

      // the preview shows the card lines
      await page.goto(`/map?open=agent:${seeded.agentId}`);
      const card = page.getByTestId("agent-card");
      await card.getByRole("tab", { name: "Prompt" }).click();
      await card.getByRole("button", { name: "Show preview" }).click();
      await card.getByRole("button", { name: "Show the full text" }).click();
      const system = card.getByTestId("preview-system");
      await expect(system).toContainText('"Billing P3" (integration): server says: "Manages invoices and customers."');
      await expect(system).toContainText("Owner note: use for invoices only");

      // switch the description off: generic line, note kept
      await page.goto("/integrations");
      await page.getByRole("button", { name: "Tools of Billing P3" }).click();
      await page.getByRole("switch", { name: /Use the server's description/ }).click();
      await expect(page.getByRole("switch", { name: /Use the server's description/ })).not.toBeChecked();
      await page.goto(`/map?open=agent:${seeded.agentId}`);
      await page.getByTestId("agent-card").getByRole("tab", { name: "Prompt" }).click();
      await page.getByTestId("agent-card").getByRole("button", { name: "Show preview" }).click();
      await page.getByTestId("agent-card").getByRole("button", { name: "Show the full text" }).click();
      await expect(page.getByTestId("preview-system")).not.toContainText("server says");
      await expect(page.getByTestId("preview-system")).toContainText("Owner note: use for invoices only");
    } finally {
      await server.close();
    }
  });
});

const MEMORY_TOOLS = ["clock.now", "calculator.evaluate", "memory.save", "memory.update", "memory.remove", "memory.search"];

test.describe("V-P4 learning memory", () => {
  test("a lesson saved in one run reaches the next: Run → Prompt shows the memory layer with m1", async ({ page }) => {
    await signIn(page);
    const seeded = await seedAgent(page, "p4", { memoryMode: "persistent", toolKeys: MEMORY_TOOLS });
    await runTask(page, seeded.agentId, "script:lesson-save");
    const saved = await api<Array<{ ref: string; type: string; status: string; content: string }>>(page, "get", `/agents/${seeded.agentId}/memory`);
    expect(saved.body).toMatchObject([{ ref: "m1", type: "lesson", status: "active", content: "When X fails, do Y" }]);

    const second = await runTask(page, seeded.agentId, "script:lesson-apply X happened");
    await page.goto(`/executions/${second}`);
    await page.getByTestId("run-prompt-details").locator("summary").click();
    const panel = page.getByTestId("run-prompt");
    await expect(panel.getByTestId("prompt-layers")).toContainText("Memory notes");
    await expect(panel.getByTestId("prompt-memory")).toContainText("m1 (lesson)");
    await panel.getByRole("button", { name: /Show the full text/ }).click();
    await expect(panel.getByTestId("prompt-system")).toContainText("[m1 lesson] When X fails, do Y");
    await expectNoAxeViolations(page);

    // the owner sees the note, how often it was used and where it came from
    await page.goto(`/map?open=agent:${seeded.agentId}`);
    await page.getByTestId("agent-card").getByRole("tab", { name: "Memory" }).click();
    const row = page.getByTestId("memory-item").filter({ hasText: "When X fails, do Y" });
    await expect(row).toContainText("m1");
    await expect(row).toContainText("used 1×");
    await expect(row.getByRole("link", { name: "A task run" })).toBeVisible();
  });
});

test.describe("V-P5 memory safety and Teach this", () => {
  test("lesson review: save, approve in the review list; a correction in chat is taught from the reply; stale notes are bulk deleted", async ({ page }) => {
    await signIn(page);
    const seeded = await seedAgent(page, "p5", { memoryMode: "persistent", toolKeys: MEMORY_TOOLS });
    await page.goto(`/map?open=agent:${seeded.agentId}`);
    const card = page.getByTestId("agent-card");
    await card.getByRole("tab", { name: "Memory" }).click();
    await card.getByRole("switch", { name: /Review lessons/ }).click();
    await expect.poll(async () => (await api<{ memory: { lessonReview: boolean } }>(page, "get", `/agents/${seeded.agentId}/prompt-settings`)).body.memory.lessonReview).toBe(true);

    // run 1 saves a lesson: it waits for the owner
    await runTask(page, seeded.agentId, "script:lesson-save");
    await page.reload();
    await page.getByTestId("agent-card").getByRole("tab", { name: "Memory" }).click();
    const review = page.getByTestId("review-list");
    await expect(review).toContainText("Waiting for your review (1)");
    await expect(review).toContainText("waits for your review");
    await expectNoAxeViolations(page);
    await review.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByTestId("review-list")).toHaveCount(0);
    await expect(page.getByTestId("memory-item").filter({ hasText: "When X fails, do Y" })).toContainText("active");

    // a conversation: the owner corrects the agent and teaches it from the reply
    await page.goto(`/map?open=agent:${seeded.agentId}`);
    const section = page.getByTestId("agent-card").getByTestId("agent-conversation");
    await section.getByRole("button", { name: "New conversation" }).click();
    const first = section.getByLabel("Message");
    await first.fill("script:chat-basic move the file to Docs");
    await first.press("Enter");
    const log = page.getByRole("log", { name: "Conversation" });
    await expect(log.getByTestId("agent-message").first()).toContainText("Hello! I am a scripted agent", { timeout: 30_000 });
    const input = page.getByTestId("conversation-view").getByLabel("Message");
    await input.fill("no, use the staging folder");
    await input.press("Enter");
    await expect(log.getByTestId("agent-message").nth(1)).toBeVisible({ timeout: 30_000 });
    await log.getByTestId("agent-message").first().getByRole("button", { name: "Teach this" }).click();
    const dialog = page.getByRole("dialog", { name: "Teach this" });
    await expect(dialog.getByLabel("What should it remember?")).toHaveValue("no, use the staging folder");
    await dialog.getByRole("button", { name: "Teach", exact: true }).click();
    await expect(dialog.getByText("Saved. The agent will use it.")).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    const notes = await api<Array<{ content: string; origin: { kind: string } }>>(page, "get", `/agents/${seeded.agentId}/memory`);
    expect(notes.body.find((n) => n.content === "no, use the staging folder")?.origin.kind).toBe("owner");

    // tidy up from the stale filter: age two notes, filter, select, delete in bulk
    for (const content of ["old fact one", "old fact two"]) await api(page, "post", `/agents/${seeded.agentId}/memory`, { content, type: "fact" });
    const all = (await api<Array<{ id: string; content: string }>>(page, "get", `/agents/${seeded.agentId}/memory`)).body;
    expect(all.length).toBeGreaterThanOrEqual(4);
    await page.goto(`/map?open=agent:${seeded.agentId}`);
    await page.getByTestId("agent-card").getByRole("tab", { name: "Memory" }).click();
    await page.getByTestId("memory-item").filter({ hasText: "old fact one" }).getByLabel(/Select m/).check();
    await page.getByTestId("memory-item").filter({ hasText: "old fact two" }).getByLabel(/Select m/).check();
    await expect(page.getByTestId("bulk-bar")).toContainText("2 selected");
    await page.getByRole("button", { name: "Delete selected" }).click();
    await page.getByRole("button", { name: "Yes, delete" }).click();
    await expect(page.getByTestId("memory-item").filter({ hasText: "old fact one" })).toHaveCount(0);
    await expectNoAxeViolations(page);
  });
});

test.describe("V-P6 recovery aids", () => {
  test("a failed last action earns one platform note in the conversation; with reminders off there is none", async ({ page }) => {
    await signIn(page);
    const seeded = await seedAgent(page, "p6");
    await page.goto(`/map?open=agent:${seeded.agentId}`);
    const section = page.getByTestId("agent-card").getByTestId("agent-conversation");
    await section.getByRole("button", { name: "New conversation" }).click();
    const first = section.getByLabel("Message");
    await first.fill("script:recover-failure go");
    await first.press("Enter");
    const log = page.getByRole("log", { name: "Conversation" });
    await expect(log.getByTestId("agent-message").filter({ hasText: "Recovered: the answer is 2." })).toBeVisible({ timeout: 30_000 });
    await expect(log.getByTestId("platform-note")).toHaveCount(1);
    await expect(log.getByTestId("platform-note")).toContainText("Platform note");
    await expect(log.getByTestId("platform-note")).toContainText("TOOL_ERROR");
    await expectNoAxeViolations(page);

    // switch reminders off in the Prompt tab: the next run ends where it ends, with no note
    await page.goto(`/map?open=agent:${seeded.agentId}`);
    const card = page.getByTestId("agent-card");
    await card.getByRole("tab", { name: "Prompt" }).click();
    const sw = card.getByRole("switch", { name: /Remind the agent/ });
    await expect(sw).toBeChecked();
    await sw.click();
    await expect.poll(async () => (await api<{ remindersEnabled: boolean }>(page, "get", `/agents/${seeded.agentId}/prompt-settings`)).body.remindersEnabled).toBe(false);
    const run = await runTask(page, seeded.agentId, "script:recover-failure");
    const events = await api<Array<{ type: string }>>(page, "get", `/executions/${run}/events?limit=1000`);
    expect(events.body.filter((e) => e.type === "platform.reminder")).toHaveLength(0);
  });
});

test.describe("V-P7 tool selection", () => {
  test("on an agent over its tool limit the preview shows the left-out integration tools with reasons; pinning one puts it in sent", async ({ page }) => {
    await signIn(page);
    const server = await startTestMcpServer({});
    try {
      const made = await api<{ id: string; tools: Array<{ id: string; key: string; name: string }> }>(page, "post", "/integrations", { name: `Tools P7 ${Date.now().toString(36)}`, kind: "mcp_streamable_http", url: server.url });
      expect(made.status).toBe(201);
      const keys = made.body.tools.map((t) => t.key);
      const seeded = await seedAgent(page, "p7", { toolKeys: ["clock.now", "calculator.evaluate", ...keys] });
      for (const t of made.body.tools) expect((await api(page, "post", "/grants", { agentId: seeded.agentId, targetKind: "tool", toolId: t.id, capabilities: ["mcp.invoke"] })).status).toBe(201);
      expect((await api(page, "patch", `/agents/${seeded.agentId}/prompt-settings`, { tools: { limitCount: 3 } })).status).toBe(200);

      await page.goto(`/map?open=agent:${seeded.agentId}`);
      const card = page.getByTestId("agent-card");
      await card.getByRole("tab", { name: "Prompt" }).click();
      await card.getByRole("button", { name: "Show preview" }).click();
      const left = card.getByTestId("preview-tools-left-out");
      await expect(left).toBeVisible();
      await expect(left).toContainText("not relevant to this request");
      const sent = card.getByTestId("preview-tools-sent");
      await expect(sent).not.toContainText(keys[0] ?? "mcp");

      // pin one integration tool in the picker; it moves to "sent"
      await card.getByRole("checkbox", { name: new RegExp((keys[0] ?? "mcp").replace(/\./g, "\\.")) }).click();
      await expect.poll(async () => (await api<{ tools: { pinned: string[] } }>(page, "get", `/agents/${seeded.agentId}/prompt-settings`)).body.tools.pinned).toContain(keys[0]);
      await card.getByRole("button", { name: "Show preview" }).click();
      await expect(card.getByTestId("preview-tools-sent")).toContainText(keys[0] ?? "mcp");
      await expectNoAxeViolations(page);
    } finally {
      await server.close();
    }
  });
});

test.describe("V-P8 lean outputs", () => {
  test("a long output is cut for the model, read back by reference, and complete on the timeline; Run → Prompt shows excerptChars", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    const sfx = Date.now().toString(36);
    const server = await startTestMcpServer({});
    const scriptPath = join(REPO_ROOT, "packages/testkit/scripts", `output-read-e2e-${sfx}.json`);
    try {
      const made = await api<{ tools: Array<{ id: string; key: string; name: string }> }>(page, "post", "/integrations", { name: `Outputs P8 ${sfx}`, kind: "mcp_streamable_http", url: server.url });
      expect(made.status).toBe(201);
      const huge = made.body.tools.find((t) => t.name === "huge_output");
      expect(huge).toBeDefined();
      const seeded = await seedAgent(page, "p8", { toolKeys: ["clock.now", huge?.key] });
      expect((await api(page, "post", "/grants", { agentId: seeded.agentId, targetKind: "tool", toolId: huge?.id, capabilities: ["mcp.invoke"] })).status).toBe(201);
      const template = JSON.parse((await import("node:fs")).readFileSync(join(REPO_ROOT, "packages/testkit/scripts/output-read.json"), "utf8").replaceAll("mcp.INTEGRATION_ID.huge_output", huge?.key ?? "")) as { turns: unknown[] };
      writeFileSync(scriptPath, JSON.stringify({ name: `output-read-e2e-${sfx}`, turns: template.turns }));

      const run = await runTask(page, seeded.agentId, `script:output-read-e2e-${sfx}`);
      const events = await api<Array<{ type: string; payload: { resultSummary?: string } }>>(page, "get", `/executions/${run}/events?limit=1000`);
      expect(events.body.filter((e) => e.type === "tool.succeeded").length).toBeGreaterThanOrEqual(3);
      const invs = await api<Array<{ id: string; toolKey: string; status: string }>>(page, "get", `/executions/${run}/tool-invocations`);
      const first = invs.body.find((i) => i.toolKey === huge?.key);
      expect(first).toBeDefined();
      const full = await api<{ text: string }>(page, "get", `/executions/${run}/tool-invocations/${first?.id ?? ""}/output`);
      expect(full.body.text.split("\n")).toHaveLength(3000);

      await page.goto(`/executions/${run}`);
      await page.getByTestId("run-prompt-details").locator("summary").click();
      await expect(page.getByTestId("prompt-excerpt-chars")).toContainText("characters");
      await expectNoAxeViolations(page);
    } finally {
      rmSync(scriptPath, { force: true });
      await server.close();
    }
  });
});

test.describe("V-P9 quality view", () => {
  test("label a reply 'said done without doing it' in two clicks, see it counted in the Quality tab, remove it", async ({ page }) => {
    await signIn(page);
    const seeded = await seedAgent(page, "p9");
    const run = await runTask(page, seeded.agentId, "script:recover-failure");

    await page.goto(`/executions/${run}`);
    const menu = page.getByTestId("label-menu").first();
    await menu.getByRole("button", { name: "Mark a problem" }).click(); // click 1
    await menu.getByRole("button", { name: "Said it was done without doing it" }).click(); // click 2
    await expect(menu.getByRole("button", { name: /Said it was done without doing it/ })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await api<Array<{ label: string }>>(page, "get", `/executions/${run}/labels`)).body.map((l) => l.label)).toEqual(["done_without_doing"]);

    await page.goto(`/map?open=agent:${seeded.agentId}`);
    const card = page.getByTestId("agent-card");
    await card.getByRole("tab", { name: "Quality" }).click();
    const quality = card.getByTestId("quality-tab");
    await expect(quality.getByRole("table", { name: "All runs" })).toContainText("1 (100%)");
    await expect(quality.getByRole("table", { name: "By base prompt" })).toContainText("default v1");
    await expectNoAxeViolations(page);

    // remove it: back to zero
    await page.goto(`/executions/${run}`);
    const again = page.getByTestId("label-menu").first();
    await again.getByRole("button", { name: "Mark a problem" }).click();
    await again.getByRole("button", { name: /Said it was done without doing it/ }).click();
    await expect.poll(async () => (await api<unknown[]>(page, "get", `/executions/${run}/labels`)).body.length).toBe(0);
    const view = await api<{ totals: { labels: { doneWithoutDoing: { count: number } } } }>(page, "get", `/agents/${seeded.agentId}/quality`);
    expect(view.body.totals.labels.doneWithoutDoing.count).toBe(0);
  });
});

test.describe("accessibility", () => {
  test("keyboard-only Prompt, Memory and Quality tabs, the Teach dialog and the label menu; axe light and dark; reduced motion", async ({ page }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signIn(page);
    const seeded = await seedAgent(page, "a11y", { memoryMode: "persistent", toolKeys: MEMORY_TOOLS });
    const run = await runTask(page, seeded.agentId, "script:lesson-save");

    await page.goto(`/map?open=agent:${seeded.agentId}`);
    const card = page.getByTestId("agent-card");
    // tabs by keyboard: focus the tab list, arrow to Prompt, then on to Quality and Memory
    await card.getByRole("tab", { name: "Details" }).focus();
    for (const name of ["Prompt", "Quality", "Memory"]) {
      await page.keyboard.press("ArrowRight");
      await expect(card.getByRole("tab", { name, selected: true })).toBeFocused();
      await expect(card.getByRole("tabpanel")).toBeVisible();
      for (const theme of ["light", "dark"] as const) {
        await setTheme(page, theme);
        await card.getByRole("tab", { name }).click();
        await expectNoAxeViolations(page);
      }
    }
    // reduced motion: no running animation on the open card
    const animated = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && !(a.effect as KeyframeEffect | null)?.target?.closest?.("[data-live-announcer]")).length);
    expect(animated).toBe(0);

    // the label menu and the Teach dialog on the run page, by keyboard
    await page.goto(`/executions/${run}`);
    const menu = page.getByTestId("label-menu").first();
    await menu.getByRole("button", { name: "Mark a problem" }).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(menu.getByRole("button", { name: "Made something up" })).toBeFocused();
    await expectNoAxeViolations(page);
    await page.keyboard.press("Enter");
    await expect(menu.getByRole("button", { name: /Made something up/ })).toHaveAttribute("aria-pressed", "true");
    await menu.getByRole("button", { name: "Teach this" }).focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Teach this" });
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});
