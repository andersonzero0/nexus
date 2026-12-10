import { expect, test } from "@playwright/test";
import { CSRF, resetPlatform, seedAgent, seedProvider, setTheme, signIn } from "./helpers.ts";

// UI phase 1 (ADR-0011): screenshots of the new shell to look at, plus the two hard checks (no sideways scroll, no console errors).
// Not a visual-regression gate: images land in test-results/shell/ for a human to open.
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

const PAGES = ["/agents", "/environments", "/resources", "/executions", "/settings"] as const;
const SIZES = [
  { name: "375", width: 375, height: 812 },
  { name: "1280", width: 1280, height: 800 },
] as const;

let conversationId = "";
const LONG_TITLE = "Why does the quarterly export of every machine inventory keep failing on the third retry after the nightly backup window closes";

test("setup: one provider, one agent and one chat with a very long title so the lists are not empty", async ({ page }) => {
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "Shell scripted");
  const agent = await seedAgent(page.request, "Shell agent", provider.id, []);
  const created = await page.request.post(`/api/agents/${agent.id}/conversations`, { data: { text: "script:chat-basic hello", clientMessageId: crypto.randomUUID() }, headers: CSRF });
  expect(created.ok()).toBe(true);
  conversationId = ((await created.json()) as { conversation: { id: string } }).conversation.id;
  const renamed = await page.request.patch(`/api/conversations/${conversationId}`, { data: { title: LONG_TITLE.slice(0, 120) }, headers: CSRF });
  expect(renamed.ok()).toBe(true);
});

for (const size of SIZES) {
  for (const theme of ["light", "dark"] as const) {
    test(`shell screens at ${size.name} px, ${theme}`, async ({ page }) => {
      const errors: string[] = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => { errors.push(e.message); });
      await page.setViewportSize({ width: size.width, height: size.height });
      await signIn(page);
      await setTheme(page, theme);
      for (const path of PAGES) {
        await page.goto(path);
        await expect(page.getByRole("main")).toBeVisible();
        await page.waitForTimeout(400);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${path} scrolls sideways at ${size.name}px`).toBeLessThanOrEqual(1);
        await page.screenshot({ path: `test-results/shell/${path.slice(1)}-${size.name}-${theme}.png`, fullPage: true });
      }
      if (size.width < 768) {
        await page.goto("/agents");
        await page.getByRole("button", { name: "Open navigation" }).click();
        await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
        await page.screenshot({ path: `test-results/shell/drawer-${size.name}-${theme}.png` });
        await page.keyboard.press("Escape");
        await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
      }
      expect(errors, "console errors").toEqual([]);
    });
  }
}

// UI phase 2: Home and the chat, with the data they show and every required state forced (DESIGN.md section 5).
for (const size of SIZES) {
  for (const theme of ["light", "dark"] as const) {
    test(`home and chat at ${size.name} px, ${theme}: with data`, async ({ page }) => {
      const errors: string[] = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => { errors.push(e.message); });
      await page.setViewportSize({ width: size.width, height: size.height });
      await signIn(page);
      await setTheme(page, theme);
      for (const [name, path] of [["home", "/"], ["chat", `/c/${conversationId}`]] as const) {
        // layout shift while the page loads (DESIGN.md section 9): collected from the first paint
        await page.addInitScript(() => {
          (window as unknown as { __cls: number }).__cls = 0;
          new PerformanceObserver((list) => { for (const e of list.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean }>) if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value; }).observe({ type: "layout-shift", buffered: true });
        });
        await page.goto(path);
        await expect(page.getByRole("main")).toBeVisible();
        await expect(name === "home" ? page.getByRole("textbox", { name: "Message" }) : page.getByTestId("conversation-view")).toBeVisible();
        await page.waitForTimeout(400);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${path} scrolls sideways at ${size.name}px`).toBeLessThanOrEqual(1);
        expect(await page.evaluate(() => (window as unknown as { __cls: number }).__cls), `${path} shifts while loading`).toBeLessThan(0.1);
        await page.screenshot({ path: `test-results/shell/${name}-data-${size.name}-${theme}.png`, fullPage: true });
      }
      expect(errors, "console errors").toEqual([]);
    });

    test(`home and chat at ${size.name} px, ${theme}: forced states`, async ({ page }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await signIn(page);
      await setTheme(page, theme);
      const api = (path: string): RegExp => new RegExp(`/api${path.replace(/[/]/g, "\\/")}(\\?.*)?$`);
      const shot = async (name: string): Promise<void> => {
        await page.waitForTimeout(400);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${name} scrolls sideways at ${size.name}px`).toBeLessThanOrEqual(1);
        await page.screenshot({ path: `test-results/shell/${name}-${size.name}-${theme}.png`, fullPage: true });
      };
      const force = async (path: string, how: "empty-list" | "error" | "offline" | "missing", then: () => Promise<void>): Promise<void> => {
        await page.route(api(path), (route) => {
          if (how === "empty-list") return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
          if (how === "offline") return route.abort("connectionrefused");
          const status = how === "missing" ? 404 : 500;
          return route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ type: "about:blank", title: "Forced", status, code: how === "missing" ? "NOT_FOUND" : "INTERNAL", detail: "Forced for the screenshot" }) });
        });
        await then();
        await page.unroute(api(path));
      };

      await force("/agents", "empty-list", async () => { await page.goto("/"); await expect(page.getByText("Create your first agent")).toBeVisible(); await shot("home-first-run"); });
      await force("/providers", "empty-list", async () => { await page.goto("/"); await expect(page.getByText(/No model is connected yet/)).toBeVisible(); await shot("home-no-model"); });
      await force("/agents", "error", async () => { await page.goto("/"); await expect(page.locator("[data-state='error']").first()).toBeVisible({ timeout: 15_000 }); await shot("home-error"); });
      await force("/agents", "offline", async () => { await page.goto("/", { waitUntil: "commit" }); await expect(page.locator("[data-state='error']").first()).toBeVisible({ timeout: 15_000 }); await shot("home-offline"); });
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => { release = r; });
      await page.route(api(`/conversations/${conversationId}`), async (route) => { await gate; await route.continue().catch(() => undefined); });
      await page.goto(`/c/${conversationId}`, { waitUntil: "commit" });
      await expect(page.locator("[data-state='loading']").first()).toBeVisible({ timeout: 10_000 });
      await shot("chat-loading");
      release();
      await page.unroute(api(`/conversations/${conversationId}`));
      await force(`/conversations/${conversationId}`, "error", async () => { await page.goto(`/c/${conversationId}`); await expect(page.locator("[data-state='error']").first()).toBeVisible({ timeout: 15_000 }); await shot("chat-error"); });
      await force(`/conversations/${conversationId}`, "missing", async () => { await page.goto(`/c/${conversationId}`); await expect(page.getByText("This chat no longer exists")).toBeVisible(); await shot("chat-missing"); });
      // an agent that was deleted: the chat opens read-only with the reason beside the composer
      await page.route(api(`/conversations/${conversationId}`), async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as Record<string, unknown>;
        await route.fulfill({ response: res, json: { ...body, agent: { ...(body["agent"] as object), deleted: true }, canSend: false, sendBlockedReason: { code: "NOT_FOUND", message: "This agent was deleted, so the chat is read-only." } } });
      });
      await page.goto(`/c/${conversationId}`);
      await expect(page.getByText("This agent was deleted, so the chat is read-only.")).toBeVisible();
      await shot("chat-deleted-agent");
      await page.unroute(api(`/conversations/${conversationId}`));
    });
  }
}
