import { expect, test } from "@playwright/test";
import { expectNoAxeViolations, resetPlatform, seedAgent, seedProvider, signIn } from "./helpers.ts";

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
  await expect(b.getByRole("list", { name: "Recent chats" }).getByRole("link")).toContainText([/from tab A|hello|scripted/i], { timeout: 30_000 });
  await context.close();
});

test("cleanup: remove what this spec seeded", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
});
