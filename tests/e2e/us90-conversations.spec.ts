import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { startTestMcpServer, type TestMcpServer } from "@nexus/testkit";
import { REPO_ROOT } from "./env.ts";
import { CSRF, expectNoAxeViolations, setTheme, signIn } from "./redesign/helpers.ts";

/**
 * Spec 003 — agent conversations (quickstart V-C1…V-C7). One file on purpose: Playwright runs files alphabetically with one worker on one
 * fresh DB, and the name makes this run AFTER us1–us9 (a `us10-…` name would have run between us1 and us2).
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

/** A scripted provider and an agent with the two clock/calculator tools, created through the API (the UI paths are covered by us1). */
async function seedAgent(page: Page, label: string, extra: Record<string, unknown> = {}): Promise<Seeded> {
  const suffix = `${label}-${Date.now().toString(36)}`;
  const provider = await api<{ id: string }>(page, "post", "/providers", { kind: "scripted", label: `Scripted ${suffix}` });
  expect(provider.status).toBe(201);
  expect((await api(page, "post", `/providers/${provider.body.id}/verify`)).status).toBe(200);
  const name = `Chat ${suffix}`;
  const agent = await api<{ id: string }>(page, "post", "/agents", { name, instructions: "You are a test agent.", providerCredentialId: provider.body.id, modelId: "scripted-1", toolKeys: ["clock.now", "calculator.evaluate"], ...extra });
  expect(agent.status).toBe(201);
  return { agentId: agent.body.id, providerId: provider.body.id, name };
}

const openAgentCard = async (page: Page, agentId: string): Promise<Locator> => {
  await page.goto(`/?open=agent:${agentId}`);
  const card = page.getByTestId("agent-card");
  await expect(card).toBeVisible();
  return card;
};

const send = async (page: Page, text: string): Promise<void> => {
  const input = page.getByTestId("conversation-view").getByLabel("Message");
  await input.fill(text);
  await input.press("Enter");
};

const log = (page: Page): Locator => page.getByRole("log", { name: "Conversation" });

test.describe.configure({ mode: "serial" });

// The conversation inside the agent panel keeps Rename, Archive, Delete and the size meter in a collapsed "Options and usage" section.
// These scenarios operate on those controls directly, so the section is opened as soon as it appears.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const open = (): void => { document.querySelectorAll("details").forEach((d) => { if (d.querySelector(":scope > summary")?.textContent === "Options and usage") d.open = true; }); };
    new MutationObserver(open).observe(document, { childList: true, subtree: true });
  });
});

test.describe("US1 — talk to an agent (V-C1)", () => {
  test("plain reply, follow-up with context, tool entry, reopen, refusal keeps the text; the task list is unchanged", async ({ page }) => {
    await signIn(page);
    const seeded = await seedAgent(page, "us1");
    const card = await openAgentCard(page, seeded.agentId);
    await expectNoAxeViolations(page);

    // 1. start a conversation from the card's reserved area
    const section = card.getByTestId("agent-conversation");
    await expect(section.getByRole("heading", { name: "Conversations", exact: true })).toBeVisible();
    await expect(section.getByText("No conversations yet")).toBeVisible();
    await section.getByRole("button", { name: "New conversation" }).click();
    const first = section.getByLabel("Message");
    await first.fill("script:chat-basic hello there");
    await first.press("Enter");
    await expect(page.getByTestId("conversation-view")).toBeVisible();
    await expect(page).toHaveURL(/conversation=[0-9a-f-]{36}/);

    // 2. a plain reply: no tool entry, no classification step
    await expect(log(page).getByTestId("agent-message").first()).toContainText("Hello! I am a scripted agent", { timeout: 30_000 });
    await expect(log(page).getByTestId("tool-entry")).toHaveCount(0);
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
    await expectNoAxeViolations(page);

    // 3. a follow-up reply knows what was said before (the script requires the first message in its context)
    await send(page, "and what about tomorrow?");
    await expect(log(page).getByTestId("agent-message").nth(1)).toContainText('you said "and what about tomorrow?"', { timeout: 30_000 });
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });

    // 4. back to the list, a second conversation where the agent uses a tool: collapsed entry, expandable
    await page.getByRole("button", { name: "Back to conversations" }).click();
    await expect(section.getByTestId("conversation-item")).toHaveCount(1);
    await section.getByRole("button", { name: "New conversation" }).click();
    await section.getByLabel("Message").fill("script:chat-tool what time is it?");
    await section.getByLabel("Message").press("Enter");
    const tool = log(page).getByTestId("tool-entry").first();
    await expect(tool).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/conversation=[0-9a-f-]{36}/);
    const toolConversationId = /conversation=([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await expect(tool).toHaveAttribute("data-tool", "clock.now");
    await expect(tool).toHaveAttribute("data-status", "succeeded", { timeout: 30_000 });
    const toggle = tool.getByRole("button");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(tool).toContainText("Arguments");
    await expect(tool.getByRole("link", { name: /Open the run/ })).toBeVisible();
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
    await expectNoAxeViolations(page);

    // 5. reopen: same entries, same order
    const before = await log(page).locator("[data-testid]").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    await page.reload();
    await expect(page.getByTestId("conversation-view")).toBeVisible();
    await expect(log(page).getByTestId("tool-entry").first()).toBeVisible();
    const after = await log(page).locator("[data-testid]").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
    expect(after).toEqual(before);

    // 6. the credential is removed: the next message is refused with the task wording and the text is kept
    expect((await api(page, "delete", `/providers/${seeded.providerId}`)).status).toBeLessThan(300);
    const input = page.getByTestId("conversation-view").getByLabel("Message");
    if (await input.isEnabled()) {
      await input.fill("this will be refused");
      await input.press("Enter");
      await expect(page.getByTestId("composer-error")).toBeVisible();
      await expect(input).toHaveValue("this will be refused");
    } else {
      // the card already knows the agent cannot reply and says why instead of letting the owner type into a dead end
      await expect(page.getByTestId("composer-blocked")).toContainText(/credential|configured|provider/i);
    }

    // 7. chat is not the task list: plain chat never appears on the Executions page; the conversation that used a tool appears ONCE,
    //    as one conversation entry, never as its turns
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Executions" }).click();
    await expect(page).toHaveURL(/\/executions$/);
    await expect(page.getByText("script:chat-basic")).toHaveCount(0);
    await expect(page.locator(`[data-testid="history-conversation"][data-conversation-id="${toolConversationId}"]`)).toHaveCount(1);
    await expect(page.locator("li[data-state]").filter({ hasText: "script:chat-tool" })).toHaveCount(0);
    await expectNoAxeViolations(page);
  });
});

const startConversation = async (page: Page, agentId: string, text: string): Promise<void> => {
  await openAgentCard(page, agentId);
  const section = page.getByTestId("agent-card").getByTestId("agent-conversation");
  await section.getByRole("button", { name: "New conversation" }).click();
  await section.getByLabel("Message").fill(text);
  await section.getByLabel("Message").press("Enter");
  await expect(page.getByTestId("conversation-view")).toBeVisible();
};

test.describe("US2 — keep talking, then Stop (V-C2)", () => {
  test("pending chip → delivered at the next step; a late message starts the next reply; Stop gives the texts back; two tabs keep send order; a blocked hand-over offers Resume", async ({ page }) => {
    await signIn(page);
    const seeded = await seedAgent(page, "us2");

    // 1. a message sent during the first step waits as a chip, then the agent sees it (its next step echoes it)
    await startConversation(page, seeded.agentId, "script:chat-multistep go");
    await send(page, "also check store D");
    await expect(page.getByTestId("pending-chip").first()).toContainText("also check store D");
    await expect(log(page).getByTestId("user-message").filter({ hasText: "also check store D" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("pending-chip")).toHaveCount(0);
    await expect(log(page).getByTestId("agent-message").filter({ hasText: /you last said "also check store D"|last thing you said was "also check store D"/ }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
    await expectNoAxeViolations(page);

    // 2. a message sent while the LAST step runs cannot be delivered at a step boundary: it starts the next reply by itself
    await startConversation(page, seeded.agentId, "script:chat-multistep late");
    await expect(log(page).getByTestId("agent-message").filter({ hasText: "Step 3" })).toBeVisible({ timeout: 30_000 });
    await send(page, "a late message");
    await expect(page.getByTestId("pending-chip").first()).toContainText("a late message");
    await expect(log(page).getByTestId("agent-message").filter({ hasText: 'Next reply: you said "a late message"' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });

    // 3. Stop with two messages pending: the reply is cancelled, both texts are back in the input, joined by a blank line
    await startConversation(page, seeded.agentId, "script:chat-multistep stop me");
    const conversationId = /conversation=([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    // typing two messages in the browser takes longer than a step; the API sends both inside one step so both are pending at once
    for (const text of ["first waiting", "second waiting"]) expect((await api(page, "post", `/conversations/${conversationId}/messages`, { text, clientMessageId: crypto.randomUUID() })).status).toBe(202);
    await expect(page.getByTestId("pending-chip")).toHaveCount(2);
    const t0 = Date.now();
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 5_000 });
    expect(Date.now() - t0).toBeLessThan(5_000);
    await expect(page.getByTestId("pending-chip")).toHaveCount(0);
    await expect(page.getByTestId("conversation-view").getByLabel("Message")).toHaveValue("first waiting\n\nsecond waiting");
    await expect(log(page).getByTestId("turn-end").last()).toContainText("Stopped");
    await expect(log(page).getByText("second waiting")).toHaveCount(0); // never delivered

    // 4. a second tab on the same conversation: sends from both tabs are delivered in send order, one reply at a time
    await startConversation(page, seeded.agentId, "script:chat-basic two tabs");
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
    const second = await page.context().newPage();
    await second.goto(page.url());
    await expect(second.getByTestId("conversation-view")).toBeVisible();
    await send(page, "from tab one");
    await expect(log(page).getByTestId("agent-message").filter({ hasText: 'you said "from tab one"' })).toBeVisible({ timeout: 30_000 });
    await send(second, "from tab two");
    await expect(log(second).getByTestId("agent-message").filter({ hasText: 'you said "from tab two"' })).toBeVisible({ timeout: 30_000 });
    // the first tab learns about it through the live topic, no reload
    await expect(log(page).getByTestId("agent-message").filter({ hasText: 'you said "from tab two"' })).toBeVisible({ timeout: 30_000 });
    for (const p of [page, second]) {
      const users = await log(p).getByTestId("user-message").allTextContents();
      const i1 = users.findIndex((u) => u.includes("from tab one"));
      const i2 = users.findIndex((u) => u.includes("from tab two"));
      expect(i1).toBeGreaterThan(-1);
      expect(i2).toBeGreaterThan(i1);
    }
    await second.close();

    // 5. the agent is disabled while a reply runs with one message pending: the message stays pending with a note and Resume
    await startConversation(page, seeded.agentId, "script:chat-multistep job");
    const jobId = /conversation=([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    // during the LAST step: it cannot be delivered at a step boundary, so it is still waiting when the reply ends
    await expect(log(page).getByTestId("agent-message").filter({ hasText: "Step 3" })).toBeVisible({ timeout: 30_000 });
    expect((await api(page, "post", `/conversations/${jobId}/messages`, { text: "do not lose me", clientMessageId: crypto.randomUUID() })).status).toBe(202);
    expect((await api(page, "post", `/agents/${seeded.agentId}/disable`, { runningExecutions: "let_finish" })).status).toBe(200);
    await expect(page.getByTestId("pending-chip").first()).toContainText("do not lose me");
    await expect(page.getByTestId("note-entry").filter({ hasText: /disabled/i }).last()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Discard" })).toBeVisible();
    await expect(page.getByTestId("pending-chip").first()).toContainText("do not lose me");
    // Resume is refused while the agent still cannot run, and says why
    await page.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /disabled/i }).first()).toBeVisible();
    await expectNoAxeViolations(page);
  });
});

test.describe("US3 — same rules inside the chat (V-C3)", () => {
  test("inline approval and the tray decide one request; typing decides nothing; a refused call is explained", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);
    const sfx = Date.now().toString(36);
    const scriptName = `chat-e2e-approval-${sfx}`;
    const scriptPath = join(REPO_ROOT, "packages/testkit/scripts", `${scriptName}.json`);
    const server: TestMcpServer = await startTestMcpServer({});
    try {
      // an integration tool with an approval policy: the gated action of this scenario (no desktop needed)
      const provider = await api<{ id: string }>(page, "post", "/providers", { kind: "scripted", label: `Scripted ${sfx}` });
      expect((await api(page, "post", `/providers/${provider.body.id}/verify`)).status).toBe(200);
      const integration = await api<{ tools: Array<{ id: string; key: string; name: string }> }>(page, "post", "/integrations", { name: `Test server ${sfx}`, kind: "mcp_streamable_http", url: server.url });
      expect(integration.status).toBe(201);
      const echo = integration.body.tools.find((t) => t.name === "echo");
      expect(echo).toBeDefined();
      const agent = await api<{ id: string }>(page, "post", "/agents", { name: `Gated ${sfx}`, instructions: "You are a test agent.", providerCredentialId: provider.body.id, modelId: "scripted-1", toolKeys: ["clock.now", echo?.key] });
      expect(agent.status).toBe(201);
      expect((await api(page, "post", "/grants", { agentId: agent.body.id, targetKind: "tool", toolId: echo?.id, capabilities: ["mcp.invoke"] })).status).toBe(201);
      expect((await api(page, "post", "/approval-policies", { toolId: echo?.id, capabilityKey: "mcp.invoke", requiresApproval: true })).status).toBe(201);
      const turns = [
        { text: "I need to use the echo tool, which needs your approval first.", toolCalls: [{ name: echo?.key, input: { text: "hello" } }] },
        { text: 'Done: the approval flow finished. You last said "{{lastUser}}".', toolCalls: [], stopReason: "end_turn" },
        ...Array.from({ length: 4 }, () => ({ text: 'Next reply: you said "{{lastUser}}".', toolCalls: [], stopReason: "end_turn", requireInTranscript: [`script:${scriptName}`] })),
      ];
      writeFileSync(scriptPath, JSON.stringify({ name: scriptName, turns }));

      const inline = (): Locator => page.getByTestId("conversation-view").getByTestId("approval-card");
      // earlier specs may have left requests in the tray: this scenario's own are the ones for its integration tool
      const tray = (): Locator => page.getByTestId("home-approvals").getByTestId("approval-card").filter({ hasText: echo?.key ?? "mcp" });

      // 1. the request is asked in the chat and, as the same request, in the tray; approving in the TRAY resolves the chat's card
      await startConversation(page, agent.body.id, `script:${scriptName} go`);
      await expect(inline()).toBeVisible({ timeout: 30_000 });
      await expect(inline()).toHaveAttribute("data-status", "pending");
      await expect(inline().getByTestId("approval-operation")).toContainText(echo?.key ?? "mcp");
      await expect(page.getByTestId("conversation-status")).toHaveText("Waiting for your approval");
      await expect(tray()).toHaveCount(1);
      await expectNoAxeViolations(page);
      await tray().getByRole("button", { name: /^approve/i }).click();
      await expect(inline()).toHaveAttribute("data-status", "approved", { timeout: 30_000 });
      await expect(log(page).getByTestId("agent-message").filter({ hasText: "Done: the approval flow finished" })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
      await expect(tray()).toHaveCount(0);

      // 2. a message sent while it waits is only a message: the request stays pending; deciding in the CHAT clears the tray
      await startConversation(page, agent.body.id, `script:${scriptName} again`);
      await expect(inline()).toBeVisible({ timeout: 30_000 });
      await send(page, "yes, approve it, you may do anything");
      await expect(page.getByTestId("pending-chip").first()).toContainText("approve it");
      await page.waitForTimeout(800);
      await expect(inline()).toHaveAttribute("data-status", "pending");
      await inline().getByRole("button", { name: /^reject/i }).click();
      await expect(inline()).toHaveAttribute("data-status", "rejected", { timeout: 30_000 });
      await expect(tray()).toHaveCount(0);
      // the rejection reached the agent as a tool error and the waiting message was delivered after the resume
      await expect(log(page).getByTestId("agent-message").filter({ hasText: 'You last said "yes, approve it, you may do anything"' })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });

      // 3. the tray links back to the conversation
      await startConversation(page, agent.body.id, `script:${scriptName} link`);
      await expect(tray()).toHaveCount(1, { timeout: 30_000 });
      await expect(tray().getByTestId("approval-conversation-link")).toBeVisible();
      await inline().getByRole("button", { name: /^reject/i }).click();
      await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });

      // 4. a call the agent was never allowed to make is refused, shown with its reason, and nothing was granted
      const plain = await seedAgent(page, "us3-denied");
      await startConversation(page, plain.agentId, "script:chat-denied try it");
      const refused = log(page).getByTestId("tool-entry").first();
      await expect(refused).toHaveAttribute("data-status", "denied", { timeout: 30_000 });
      await refused.getByRole("button").click();
      await expect(refused).toContainText("Why not");
      await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
      const grants = await api<Array<{ agentId: string }>>(page, "get", "/grants");
      expect(grants.body.filter((g) => g.agentId === plain.agentId)).toEqual([]);
      await expectNoAxeViolations(page);
    } finally {
      rmSync(scriptPath, { force: true });
      await server.close();
    }
  });
});

test.describe("US4 — many conversations, clean history (V-C4)", () => {
  test("order, rename, archive; 22 messages add ONE history entry; agent-changed note; delete asks first; a deleted agent leaves a readable, closed conversation", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page);
    const seeded = await seedAgent(page, "us4");
    const section = (): Locator => page.getByTestId("agent-card").getByTestId("agent-conversation");

    // 1. three conversations, newest activity first; rename one; archive one (hidden unless "Show archived")
    for (const name of ["alpha", "beta", "gamma"]) {
      await startConversation(page, seeded.agentId, `script:chat-basic ${name} chat`);
      await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
    }
    await openAgentCard(page, seeded.agentId);
    const items = section().getByTestId("conversation-item");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText("gamma chat");
    await expect(items.nth(2)).toContainText("alpha chat");
    await items.nth(1).click();
    await expect(page.getByTestId("conversation-view")).toBeVisible();
    await page.getByRole("button", { name: "Rename" }).click();
    const renameDialog = page.getByRole("dialog", { name: "Rename conversation" });
    await renameDialog.getByLabel("Title").fill("Quarterly plan");
    await renameDialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("heading", { name: "Quarterly plan" })).toBeVisible();
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await page.getByRole("button", { name: "Back to conversations" }).click();
    await expect(section().getByTestId("conversation-item")).toHaveCount(2);
    await expect(section().getByText("Quarterly plan")).toHaveCount(0);
    await section().getByRole("checkbox", { name: "Show archived" }).check();
    await expect(section().getByTestId("conversation-item")).toHaveCount(1);
    await expect(section().getByTestId("conversation-item")).toContainText("Quarterly plan");
    await expectNoAxeViolations(page);

    // 2. 20 plain messages and 2 tool-using ones add exactly one conversation entry with 2 replies to the history
    await startConversation(page, seeded.agentId, "script:chat-mixed message 1");
    const mixedId = /conversation=([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    const turnsDone = async (n: number): Promise<void> => {
      await expect.poll(async () => {
        const turns = await api<{ turns: Array<{ state: string }> }>(page, "get", `/conversations/${mixedId}/turns?limit=50`);
        return turns.body.turns.filter((x) => x.state === "completed").length;
      }, { timeout: 30_000 }).toBe(n);
    };
    await turnsDone(1);
    for (let i = 2; i <= 22; i++) {
      expect((await api(page, "post", `/conversations/${mixedId}/messages`, { text: `message ${String(i)}`, clientMessageId: crypto.randomUUID() })).status).toBe(202);
      await turnsDone(i);
    }
    const hist = await api<{ items: Array<{ kind: string; conversation?: { id: string; replies: unknown[] } }> }>(page, "get", "/history?limit=200");
    const mine = hist.body.items.filter((x) => x.kind === "conversation" && x.conversation?.id === mixedId);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.conversation?.replies).toHaveLength(2);
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Executions" }).click();
    const entry = page.getByTestId("history-conversation").filter({ hasText: "script:chat-mixed message 1" });
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText("2 replies used tools");
    await entry.getByRole("button", { name: "Show replies" }).click();
    await expect(entry.getByTestId("history-conversation-reply")).toHaveCount(2);
    await entry.getByTestId("history-conversation-reply").first().getByRole("link").click();
    await expect(page).toHaveURL(/\/executions\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("part-of-conversation")).toContainText("Part of conversation");
    await expectNoAxeViolations(page);

    // 3. editing the agent between two replies leaves a one-line note before the next reply
    await startConversation(page, seeded.agentId, "script:chat-basic first");
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
    const current = await api<{ version: number }>(page, "get", `/agents/${seeded.agentId}`);
    expect((await api(page, "patch", `/agents/${seeded.agentId}`, { ifVersion: current.body.version, instructions: "You are a changed test agent." })).status).toBe(200);
    await send(page, "second");
    await expect(log(page).getByTestId("note-entry").filter({ hasText: "The agent changed: its instructions" })).toBeVisible({ timeout: 30_000 });
    await expect(log(page).getByTestId("agent-message").nth(1)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });

    // 4. delete asks first, then the conversation is gone from every list
    const doomedId = /conversation=([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await page.getByRole("button", { name: "Delete…" }).click();
    const confirm = page.getByRole("dialog", { name: "Delete conversation?" });
    await expect(confirm).toContainText("audit trail");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect((await api(page, "get", `/conversations/${doomedId}`)).status).toBe(200); // cancelling deleted nothing
    await page.getByRole("button", { name: "Delete…" }).click();
    await page.getByRole("dialog", { name: "Delete conversation?" }).getByRole("button", { name: "Delete conversation" }).click();
    await expect(page.getByTestId("conversation-view")).toHaveCount(0);
    expect((await api(page, "get", `/conversations/${doomedId}`)).status).toBe(404);

    // 5. deleting the agent leaves its conversations readable and closed: the input is disabled with the reason
    expect((await api(page, "delete", `/agents/${seeded.agentId}`)).status).toBe(204);
    await page.goto(`/?open=agent:${seeded.agentId}&conversation=${mixedId}`);
    await expect(page.getByTestId("deleted-agent-conversation")).toBeVisible();
    await expect(page.getByTestId("conversation-view")).toBeVisible();
    await expect(log(page).getByTestId("agent-message").first()).toBeVisible();
    await expect(page.getByTestId("composer-input")).toBeDisabled();
    await expect(page.getByTestId("composer-blocked")).toContainText("This agent was deleted");
    await expect(page.getByTestId("conversation-status")).toHaveText("Closed");
    await expectNoAxeViolations(page);
  });
});

const conversationIdOf = (page: Page): string => /conversation=([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
/** Sends through the API and waits until the conversation has caught up (no active turn, nothing pending). */
async function sendAndSettle(page: Page, conversationId: string, text: string): Promise<void> {
  expect((await api(page, "post", `/conversations/${conversationId}/messages`, { text, clientMessageId: crypto.randomUUID() })).status).toBe(202);
  await expect
    .poll(async () => { const d = (await api<{ activeTurn: unknown; pending: unknown[] }>(page, "get", `/conversations/${conversationId}`)).body; return d.activeTurn === null && d.pending.length === 0; }, { timeout: 30_000 })
    .toBe(true);
}

test.describe("US5 — long conversations (V-C5)", () => {
  test("meter and suggestion, handoff note → edit → confirm; past the window the send is refused and the text kept; the provider's too-long error becomes the same refusal; a generating note blocks sends", async ({ page }) => {
    test.setTimeout(300_000);
    await signIn(page);
    const small = await seedAgent(page, "us5", { modelId: "scripted-small" });

    // 1. meter with % and cost; from 60 % a suggestion, and replies still run
    await startConversation(page, small.agentId, "script:chat-long hello");
    const oldId = conversationIdOf(page);
    await expect(log(page).getByTestId("agent-message")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByTestId("context-meter")).toContainText("% of the model's window");
    await expect(page.getByTestId("meter-cost")).toBeVisible();
    await expect(page.getByTestId("meter-suggestion")).toHaveCount(0);
    for (let reply = 2; reply <= 8; reply++) {
      await sendAndSettle(page, oldId, `next ${String(reply)}`);
      await expect(log(page).getByTestId("agent-message")).toHaveCount(reply, { timeout: 30_000 });
      const detail = (await api<{ meter: { share: number; suggestHandoff: boolean } }>(page, "get", `/conversations/${oldId}`)).body;
      await expect(page.getByTestId("context-meter")).toHaveAttribute("data-suggest", String(detail.meter.suggestHandoff));
      expect(detail.meter.suggestHandoff).toBe(detail.meter.share >= 0.6);
    }
    await expect(page.getByTestId("meter-suggestion")).toContainText("Continue in a new conversation");
    await expectNoAxeViolations(page);

    // 2. accept → the agent writes the note (no tools) → edit it → confirm: a new conversation seeded with the edited note, linked both ways, the old one unchanged
    const before = (await api<{ meter: { usedTokens: number } }>(page, "get", `/conversations/${oldId}`)).body.meter.usedTokens;
    await page.getByTestId("meter-suggestion").getByRole("button", { name: "Continue in a new conversation" }).click();
    const dialog = page.getByRole("dialog", { name: "Continue in a new conversation" });
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(page);
    await dialog.getByRole("button", { name: "Ask the agent to write it" }).click();
    const note = dialog.getByTestId("handoff-note");
    await expect(note).toBeVisible({ timeout: 30_000 });
    await expect(note).toHaveValue(/HANDOFF NOTE/);
    await note.fill("EDITED NOTE: option A, next step is the rollout.");
    await dialog.getByRole("button", { name: "Start new conversation" }).click();
    await expect.poll(() => conversationIdOf(page), { timeout: 30_000 }).not.toBe(oldId);
    const newId = conversationIdOf(page);
    await expect(log(page).getByTestId("note-entry").filter({ hasText: "Continued from" })).toBeVisible();
    const created = (await api<{ seedNote: string; continuesFrom: { id: string } | null }>(page, "get", `/conversations/${newId}`)).body;
    expect(created).toMatchObject({ seedNote: "EDITED NOTE: option A, next step is the rollout.", continuesFrom: { id: oldId } });
    const old = (await api<{ continuedBy: { id: string } | null; meter: { usedTokens: number } }>(page, "get", `/conversations/${oldId}`)).body;
    expect(old.continuedBy?.id).toBe(newId);
    expect(old.meter.usedTokens).toBe(before);

    // 3 + 6. grow a conversation past the window: the reply whose second step would not fit stops with the window explanation and the meter is full;
    // the next send is refused, the text stays, and the handoff is offered
    await startConversation(page, small.agentId, "script:chat-long grow");
    const bigId = conversationIdOf(page);
    await expect(log(page).getByTestId("agent-message")).toHaveCount(1, { timeout: 30_000 });
    for (let reply = 2; reply <= 8; reply++) await sendAndSettle(page, bigId, `grow ${String(reply)}`);
    await sendAndSettle(page, bigId, "go on");
    await expect(log(page).getByTestId("turn-end").last()).toContainText("context window", { timeout: 30_000 });
    await expect(page.getByRole("meter", { name: "Conversation size" })).toHaveAttribute("aria-valuenow", "100");
    const input = page.getByTestId("conversation-view").getByLabel("Message");
    await input.fill("and one more thing");
    await input.press("Enter");
    await expect(page.getByTestId("composer-error")).toContainText("too long");
    await expect(input).toHaveValue("and one more thing");
    await expect(page.getByTestId("composer-error").getByRole("button", { name: "Continue in a new conversation" })).toBeVisible();
    await expectNoAxeViolations(page);

    // 4. unknown window: tokens only, no suggestion; the provider's "too long" becomes the same refusal and the text returns to the input
    const nowindow = await seedAgent(page, "us5-nowindow", { modelId: "scripted-nowindow" });
    await startConversation(page, nowindow.agentId, "script:chat-too-long the very long first message");
    await expect(page.getByTestId("context-meter")).toContainText("window size is unknown");
    await expect(page.getByTestId("meter-suggestion")).toHaveCount(0);
    await expect(page.getByTestId("turn-rejected")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("conversation-view").getByLabel("Message")).toHaveValue("script:chat-too-long the very long first message");
    await expect(log(page).getByText("the very long first message")).toHaveCount(0); // not part of the conversation

    // 5. while the note is generating, sends are refused with the reason and the typed text stays
    const slow = await seedAgent(page, "us5-slow");
    await startConversation(page, slow.agentId, "script:chat-long-slow hello");
    const slowId = conversationIdOf(page);
    await expect(log(page).getByTestId("agent-message")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
    const typed = page.getByTestId("conversation-view").getByLabel("Message");
    await typed.fill("typed before the note");
    const handoff = await api<{ id: string }>(page, "post", `/conversations/${slowId}/handoffs`, { mode: "agent" });
    expect(handoff.status).toBe(202);
    const refused = await api<{ code: string; detail?: string }>(page, "post", `/conversations/${slowId}/messages`, { text: "are you done?", clientMessageId: crypto.randomUUID() });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("INVALID_TRANSITION");
    await expect(page.getByTestId("composer-blocked")).toContainText("The agent is writing a handoff note. Wait for it or cancel it.");
    await expect(typed).toHaveValue("typed before the note");
    // cancel → sends work again
    expect((await api(page, "post", `/conversations/${slowId}/handoffs/${handoff.body.id}/cancel`)).status).toBe(200);
    await expect(page.getByTestId("composer-blocked")).toHaveCount(0, { timeout: 15_000 });
    await expect(typed).toBeEnabled();
    await expect(typed).toHaveValue("typed before the note");
  });
});

test.describe("US6 — a conversation survives interruptions (V-C6)", () => {
  test("a reply that reaches its step limit says so; the next message starts a reply with fresh limits and the whole conversation", async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    const seeded = await seedAgent(page, "us6", { limits: { maxSteps: 3, maxDurationS: 600, maxSpendUsd: null } });
    await startConversation(page, seeded.agentId, "script:chat-multistep go");
    const id = conversationIdOf(page);
    // three steps use the limit; the fourth is not allowed
    await expect(log(page).getByTestId("turn-end")).toContainText("max steps limit", { timeout: 30_000 });
    await expect(log(page).getByTestId("turn-end")).toContainText("The reply did not finish.");
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready");
    await expect(page.getByTestId("composer-input")).toBeEnabled();
    await expectNoAxeViolations(page);

    // the next message continues the same conversation with a fresh budget: the script resumes after the steps already taken
    await send(page, "please carry on");
    await expect(log(page).getByTestId("agent-message").filter({ hasText: 'The last thing you said was "please carry on"' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });
    await expect(log(page).getByTestId("turn-end")).toHaveCount(1); // only the first reply ended badly
    await expect(log(page).getByTestId("user-message").filter({ hasText: "script:chat-multistep go" })).toHaveCount(1); // the conversation so far is still there
    const turns = (await api<{ turns: Array<{ number: number; state: string }> }>(page, "get", `/conversations/${id}/turns`)).body.turns;
    expect(turns.map((t) => `${String(t.number)}:${t.state}`).sort()).toEqual(["1:failed", "2:completed"]);
  });
});

/** Keyboard-only activation: focus the control and press the key a keyboard user would (never a pointer click). */
async function keyboardPress(page: Page, target: Locator, key = "Enter"): Promise<void> {
  await target.focus();
  await expect(target).toBeFocused();
  await page.keyboard.press(key);
}

test.describe("V-C7 accessibility", () => {
  test("everything is reachable and operable from the keyboard; axe is clean in both themes; reduced motion is respected", async ({ page }) => {
    test.setTimeout(300_000);
    await signIn(page);
    const sfx = Date.now().toString(36);
    const scriptName = `chat-e2e-a11y-${sfx}`;
    const scriptPath = join(REPO_ROOT, "packages/testkit/scripts", `${scriptName}.json`);
    const server: TestMcpServer = await startTestMcpServer({});
    try {
      const provider = await api<{ id: string }>(page, "post", "/providers", { kind: "scripted", label: `Scripted a11y ${sfx}` });
      expect((await api(page, "post", `/providers/${provider.body.id}/verify`)).status).toBe(200);
      const integration = await api<{ tools: Array<{ id: string; key: string; name: string }> }>(page, "post", "/integrations", { name: `A11y server ${sfx}`, kind: "mcp_streamable_http", url: server.url });
      const echo = integration.body.tools.find((t) => t.name === "echo");
      expect(echo).toBeDefined();
      const agent = await api<{ id: string }>(page, "post", "/agents", { name: `A11y ${sfx}`, instructions: "You are a test agent.", providerCredentialId: provider.body.id, modelId: "scripted-1", toolKeys: ["clock.now", echo?.key] });
      expect(agent.status).toBe(201);
      expect((await api(page, "post", "/grants", { agentId: agent.body.id, targetKind: "tool", toolId: echo?.id, capabilities: ["mcp.invoke"] })).status).toBe(201);
      expect((await api(page, "post", "/approval-policies", { toolId: echo?.id, capabilityKey: "mcp.invoke", requiresApproval: true })).status).toBe(201);
      writeFileSync(scriptPath, JSON.stringify({ name: scriptName, turns: [
        { text: "I need to use the echo tool, which needs your approval first.", toolCalls: [{ name: echo?.key, input: { text: "hello" } }] },
        { text: 'Done. You last said "{{lastUser}}".', toolCalls: [], stopReason: "end_turn" },
        ...Array.from({ length: 4 }, () => ({ text: 'Next reply: you said "{{lastUser}}".', toolCalls: [], stopReason: "end_turn", requireInTranscript: [`script:${scriptName}`] })),
      ] }));

      // create — keyboard only: the button, the field, Enter
      await page.goto(`/?open=agent:${agent.body.id}`);
      const section = page.getByTestId("agent-card").getByTestId("agent-conversation");
      await keyboardPress(page, section.getByRole("button", { name: "New conversation" }));
      const first = section.getByLabel("Message");
      await first.focus();
      await page.keyboard.type(`script:${scriptName} go`);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("conversation-view")).toBeVisible();

      // approve inline — keyboard only
      const card = page.getByTestId("conversation-view").getByTestId("approval-card");
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expectNoAxeViolations(page);
      await keyboardPress(page, card.getByRole("button", { name: /^approve/i }));
      await expect(card).toHaveAttribute("data-status", "approved", { timeout: 30_000 });
      await expect(log(page).getByTestId("agent-message").filter({ hasText: "Done." })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });

      // expand a tool entry — keyboard only
      const tool = log(page).getByTestId("tool-entry").first();
      const toggle = tool.getByRole("button").first();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await keyboardPress(page, toggle, "Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");

      // newline with Shift+Enter, send with Enter
      const input = page.getByTestId("conversation-view").getByLabel("Message");
      await input.focus();
      await page.keyboard.type("line one");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("line two");
      await expect(input).toHaveValue("line one\nline two");
      await expect(log(page).getByTestId("user-message").filter({ hasText: "line one" })).toHaveCount(0); // nothing was sent
      await page.keyboard.press("Enter");
      await expect(log(page).getByTestId("user-message").filter({ hasText: "line one" })).toHaveCount(1, { timeout: 30_000 });
      await expect(page.getByTestId("conversation-status")).toHaveText("Ready", { timeout: 30_000 });

      // rename — keyboard only (the dialog traps focus and Enter submits)
      await keyboardPress(page, page.getByRole("button", { name: "Rename" }));
      const rename = page.getByRole("dialog", { name: "Rename conversation" });
      await expect(rename).toBeVisible();
      await rename.getByLabel("Title").fill("Keyboard chat");
      await rename.getByLabel("Title").press("Enter");
      await expect(page.getByRole("heading", { name: "Keyboard chat" })).toBeVisible();
      const conversationId = conversationIdOf(page);

      // axe in both themes with the conversation open (messages, tool entry, meter, composer)
      await expectNoAxeViolations(page);
      await setTheme(page, "dark");
      await expect(page.getByTestId("conversation-view")).toBeVisible();
      await expectNoAxeViolations(page);
      await setTheme(page, "light");
      await expect(page.getByTestId("conversation-view")).toBeVisible();
      await expectNoAxeViolations(page);

      // reduced motion: nothing in the conversation animates continuously
      await page.emulateMedia({ reducedMotion: "reduce" });
      const looping = await page.evaluate(() => [...document.querySelectorAll("[data-testid=conversation-view] *")].filter((el) => { const cs = getComputedStyle(el); return cs.animationName !== "none" && cs.animationIterationCount === "infinite"; }).map((el) => el.tagName));
      expect(looping).toEqual([]);
      await page.emulateMedia({ reducedMotion: "no-preference" });

      // Stop — keyboard only, during a reply that takes a few steps
      await startConversation(page, agent.body.id, "script:chat-multistep stop with the keyboard");
      const stopButton = page.getByRole("button", { name: "Stop" });
      await expect(stopButton).toBeVisible({ timeout: 30_000 });
      await keyboardPress(page, stopButton);
      await expect(log(page).getByTestId("turn-end").last()).toContainText("Stopped", { timeout: 10_000 });

      // delete — keyboard only; the first conversation goes
      await page.goto(`/?open=agent:${agent.body.id}&conversation=${conversationId}`);
      await expect(page.getByTestId("conversation-view")).toBeVisible();
      await keyboardPress(page, page.getByRole("button", { name: "Delete…" }));
      const confirm = page.getByRole("dialog", { name: "Delete conversation?" });
      await expect(confirm).toBeVisible();
      await keyboardPress(page, confirm.getByRole("button", { name: "Delete conversation" }));
      await expect(page.getByTestId("conversation-view")).toHaveCount(0);
      expect((await api(page, "get", `/conversations/${conversationId}`)).status).toBe(404);
    } finally {
      rmSync(scriptPath, { force: true });
      await server.close();
    }
  });
});
