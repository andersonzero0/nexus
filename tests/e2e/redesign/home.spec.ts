import { expect, test } from "@playwright/test";
import { CSRF, expectNoAxeViolations, listJson, resetPlatform, seedAgent, seedEnvironment, seedGrant, seedProvider, signIn } from "./helpers.ts";

// Phase 2: the conversation-first home, the chat in the main pane, and the old deep links.
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

const AGENT = "Home agent";
let agentId = "";

test("setup: an empty platform with a scripted model and one agent", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Home scripted");
  agentId = (await seedAgent(page.request, AGENT, provider.id, [])).id;
});

test("Home: type a message, land in the chat, get a reply, and see the chat in Recent", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(/Good (morning|afternoon|evening)/);
  const message = page.getByRole("textbox", { name: "Message" });
  await expect(message).toBeFocused();
  await expectNoAxeViolations(page);
  await message.fill("script:chat-basic hello from home");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("agent-message").first()).toContainText("Hello! I am a scripted agent", { timeout: 30_000 });
  await expect(page.getByRole("group", { name: "Chat header" })).toContainText(AGENT);
  await expectNoAxeViolations(page);
  await expect(page.getByRole("list", { name: "Recent chats" }).getByRole("link").first()).toHaveAttribute("aria-current", "page");
});

test("an old canvas deep link lands on the same chat", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await page.getByRole("list", { name: "Recent chats" }).getByRole("link").first().click();
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}$/);
  const chatUrl = new URL(page.url());
  const conversationId = chatUrl.pathname.split("/").pop() ?? "";
  await page.goto(`/?open=agent:${agentId}&conversation=${conversationId}`);
  await expect(page).toHaveURL(new RegExp(`/c/${conversationId}$`));
  await page.goto(`/?open=agent:${agentId}`);
  await expect(page).toHaveURL(/\/map\?open=agent/);
  await page.goto("/?open=env:00000000-0000-4000-8000-000000000001");
  await expect(page).toHaveURL(/\/map\?open=env/);
  await page.goto("/?open=res:00000000-0000-4000-8000-000000000001");
  await expect(page).toHaveURL(/\/map\?open=res/);
  await page.goto("/?open=models");
  await expect(page).toHaveURL(/\/map\?open=models/);
});

test("a chat that does not exist says so and leads home", async ({ page }) => {
  await signIn(page);
  await page.goto("/c/00000000-0000-4000-8000-000000000000");
  await expect(page.getByText("This chat no longer exists")).toBeVisible();
  await page.getByRole("link", { name: "Home" }).first().click();
  await expect(page).toHaveURL(/\/$/);
});

test("two tabs: a chat started in tab A shows in tab B's Recent without a reload", async ({ browser }) => {
  const context = await browser.newContext();
  const a = await context.newPage();
  const b = await context.newPage();
  await signIn(a);
  await b.goto("/");
  await expect(b.getByRole("navigation", { name: "Main" })).toBeVisible();
  await a.goto("/");
  await a.getByRole("textbox", { name: "Message" }).fill("script:chat-basic from tab A");
  await a.getByRole("button", { name: "Send" }).click();
  await expect(a).toHaveURL(/\/c\//);
  // the title is the new message: an older chat from this spec cannot satisfy it
  await expect(b.getByRole("list", { name: "Recent chats" }).getByRole("link").filter({ hasText: /from tab A/ })).toHaveCount(1, { timeout: 30_000 });
  await context.close();
});

test("a machine chosen on Home opens its screen beside the chat; the approval is decided inline; control is taken and handed back before the screen closes", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await signIn(page);
  const provider = (await listJson<{ id: string }>(page.request, "/providers"))[0];
  const machineName = `Home machine ${Date.now().toString(36)}`;
  const env = await seedEnvironment(page.request, machineName);
  const tools = await listJson<{ key: string; resourceType: string | null; kind: string }>(page.request, "/tools");
  const desk = await seedAgent(page.request, "Desk agent", provider?.id ?? "", tools.filter((t) => t.kind === "resource" && t.resourceType === "desktop").map((t) => t.key));
  const desktop = (await listJson<{ id: string; type: string }>(page.request, "/resources")).find((r) => r.type === "desktop");
  await seedGrant(page.request, desk.id, desktop?.id ?? "", ["desktop.view", "desktop.input"]);
  const policy = await page.request.post("/api/approval-policies", { data: { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true }, headers: CSRF });
  expect([200, 201, 409]).toContain(policy.status());

  await page.goto("/");
  await page.getByRole("combobox", { name: "Agent" }).selectOption({ label: "Desk agent" });
  await page.getByRole("combobox", { name: "Machine" }).selectOption({ label: machineName });
  await page.getByRole("textbox", { name: "Message" }).fill("script:approval-click probe");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page).toHaveURL(new RegExp(`/c/[0-9a-f-]{36}\\?machine=${env.id}`));
  const screen = page.getByRole("complementary", { name: "Machine screen" });
  await expect(screen.getByTestId("live-view")).toBeVisible({ timeout: 60_000 });

  const approval = page.getByTestId("inline-approval").getByTestId("approval-card");
  await expect(approval).toHaveCount(1, { timeout: 90_000 });
  await expect(page.getByTestId("pending-badge")).toHaveText("1");
  await approval.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("pending-badge")).toHaveCount(0, { timeout: 30_000 });

  await screen.getByRole("button", { name: "Expand" }).click();
  await screen.getByRole("button", { name: "Take control" }).click();
  await expect(screen.getByText("You are in control")).toBeVisible({ timeout: 20_000 });
  await expect(screen.getByRole("button", { name: "Close screen" })).toBeDisabled();
  await screen.getByRole("button", { name: "Hand back to the agent" }).click();
  await expect(screen.getByRole("button", { name: "Close screen" })).toBeEnabled({ timeout: 15_000 });
  await screen.getByRole("button", { name: "Close screen" }).click();
  await expect(screen).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test("cleanup: remove what this spec seeded", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
});
