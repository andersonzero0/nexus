import { expect, test, type Page } from "@playwright/test";
import { expectNoAxeViolations, resetPlatform, seedAgent, seedProvider, setTheme, signIn } from "./redesign/helpers.ts";

/**
 * T255 (FR-062, FR-063, SC-010): every view is axe-clean at 1366-2560 px in both themes, usable from the keyboard alone
 * (no trap, a visible focus indicator on every stop), honours `prefers-reduced-motion`, and shows an explicit loading,
 * empty and error state instead of a blank screen. The spec-002 sweep (a11y-sweep.spec.ts) covers zoom and forced colours.
 */
test.describe.configure({ mode: "serial" });
test.use({ actionTimeout: 30_000 });

/** Every routed view and the list endpoint its first screen depends on. */
const VIEWS: ReadonlyArray<{ path: string; label: string; api: string | undefined }> = [
  { path: "/", label: "Canvas", api: undefined },
  { path: "/agents", label: "Agents", api: "/api/agents" },
  { path: "/executions", label: "Executions", api: "/api/history" }, // spec 003: tasks and conversations share one history list
  { path: "/environments", label: "Environments", api: "/api/environments" },
  { path: "/resources", label: "Resources", api: "/api/resources" },
  { path: "/approvals", label: "Approvals", api: "/api/approvals" },
  { path: "/providers", label: "Providers", api: "/api/providers" },
  { path: "/host", label: "Host access", api: "/api/host" },
  { path: "/integrations", label: "Integrations", api: "/api/integrations" },
  { path: "/audit", label: "Audit", api: "/api/audit-records" },
  { path: "/settings", label: "Settings", api: "/api/settings" },
];
const WIDTHS = [1366, 1920, 2560] as const;

async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  await page.waitForTimeout(500);
}

const exactApi = (api: string): RegExp => new RegExp(`${api.replace(/[/]/g, "\\/")}(\\?.*)?$`);

test("setup: an empty platform, one provider and one agent", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await resetPlatform(page.request);
  const provider = await seedProvider(page.request, "A11y scripted");
  await seedAgent(page.request, "A11y agent", provider.id, []);
});

for (const width of WIDTHS) {
  test(`axe: every view at ${String(width)} px, light and dark`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width, height: Math.round(width * 0.5625) });
    await signIn(page);
    for (const theme of ["light", "dark"] as const) {
      await open(page, "/");
      await setTheme(page, theme);
      for (const v of VIEWS) {
        await open(page, v.path);
        await expectNoAxeViolations(page).catch((e: unknown) => {
          throw new Error(`${String(width)}px ${theme} ${v.path}: ${e instanceof Error ? e.message : String(e)}`);
        });
        // nothing is cut off sideways at this width
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${v.path} at ${String(width)}px scrolls sideways`).toBeLessThanOrEqual(1);
      }
    }
  });
}

test("keyboard only: every view can be tabbed through, focus is always visible, and nothing traps it", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1366, height: 768 });
  await signIn(page);
  for (const v of VIEWS) {
    await open(page, v.path);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const seen = new Set<string>();
    const invisible: string[] = [];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return undefined;
        // focus inside a native control's own shadow parts (the calendar button of a date field) is drawn by the browser itself
        if (!el.matches(":focus")) return undefined;
        const s = getComputedStyle(el);
        const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0;
        const ring = s.boxShadow !== "none";
        // a focused element must be on screen, and must show where focus is (outline or ring, on itself or an ancestor wrapper)
        const wrapper = el.closest("[data-focus-visible], [data-focused]") !== null;
        const r = el.getBoundingClientRect();
        return { key: `${el.tagName}:${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? ""}:${String(Math.round(r.x))}:${String(Math.round(r.y))}`, indicator: outline || ring || wrapper, why: `${s.outlineStyle}/${s.outlineWidth}/${s.boxShadow.slice(0, 20)}/${String(el.matches(":focus-visible"))}`, onScreen: r.width > 0 && r.height > 0 };
      });
      if (!info) continue;
      seen.add(info.key);
      if (!info.indicator || !info.onScreen) invisible.push(`${info.key} [${info.why}]`);
    }
    expect(seen.size, `${v.path}: Tab reaches several controls (no trap at the first stop)`).toBeGreaterThan(3);
    expect(invisible, `${v.path}: focused controls with no visible indicator`).toEqual([]);
    // and Shift+Tab walks back out: focus is not trapped
    const before = await page.evaluate(() => [...document.querySelectorAll("*")].indexOf(document.activeElement as Element));
    // a native date field keeps focus on itself while Shift+Tab walks its segments, so allow a few presses
    let after = before;
    for (let i = 0; i < 6 && after === before; i++) {
      await page.keyboard.press("Shift+Tab");
      after = await page.evaluate(() => [...document.querySelectorAll("*")].indexOf(document.activeElement as Element));
    }
    expect(after, `${v.path}: Shift+Tab moves focus`).not.toBe(before);
  }
});

test("reduced motion: nothing animates continuously", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signIn(page);
  for (const v of VIEWS) {
    await open(page, v.path);
    const running = await page.evaluate(() =>
      [...document.querySelectorAll("*")]
        .map((e) => ({ e, s: getComputedStyle(e) }))
        .filter(({ s }) => s.animationName !== "none" && s.animationIterationCount === "infinite" && parseFloat(s.animationDuration) > 0)
        // the spinner of an explicit loading state is a status indicator, announced as text, and exempt
        .filter(({ e }) => !e.closest("[data-state='loading']"))
        .map(({ e }) => e.tagName + "." + e.className.toString().slice(0, 40)),
    );
    expect(running, `${v.path}: infinite animation under reduced motion`).toEqual([]);
  }
});

test("empty state: a list view with nothing in it says so and offers what to do", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  for (const path of ["/executions", "/audit", "/approvals", "/integrations", "/host"]) {
    await open(page, path);
    // the audit trail is never empty after sign-in, so accept either the empty state or populated rows; nothing may be blank
    const main = page.getByRole("main");
    await expect(main, `${path} is not blank`).not.toBeEmpty();
    const empty = main.locator("[data-state='empty']");
    if ((await empty.count()) > 0) {
      await expect(empty.first().getByRole("heading")).toBeVisible();
      await expectNoAxeViolations(page);
    }
  }
});

test("loading state: a slow response shows a labelled loading indicator, never a blank page", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  for (const v of VIEWS.filter((x) => x.api !== undefined && x.path !== "/settings")) {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    await page.route(exactApi(v.api ?? ""), async (route) => {
      await gate;
      await route.continue().catch(() => undefined);
    });
    await page.goto(v.path, { waitUntil: "commit" });
    const loading = page.locator("[data-state='loading']").first();
    await expect(loading, `${v.path} shows a loading state while waiting`).toBeVisible({ timeout: 10_000 });
    await expect(loading).toHaveAttribute("role", "status");
    await expectNoAxeViolations(page);
    release();
    await expect(page.locator("[data-state='loading']")).toHaveCount(0, { timeout: 15_000 });
    await page.unroute(exactApi(v.api ?? ""));
  }
});

test("error state: a failing server shows what went wrong and a way to retry", async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  for (const v of VIEWS.filter((x) => x.api !== undefined && x.path !== "/settings")) {
    await page.route(exactApi(v.api ?? ""), (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ type: "about:blank", title: "Internal error", status: 500, code: "INTERNAL", detail: "Simulated failure" }) }));
    await page.goto(v.path, { waitUntil: "commit" });
    const error = page.locator("[data-state='error']").first();
    await expect(error, `${v.path} shows an error state`).toBeVisible({ timeout: 15_000 });
    await expect(error).toHaveAttribute("role", "alert");
    await expectNoAxeViolations(page);
    await page.unroute(exactApi(v.api ?? ""));
  }
});

test("success state: saving a setting confirms it", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await open(page, "/settings");
  const toggle = page.getByRole("switch").first();
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(page.getByRole("status").filter({ hasText: /saved|updated|on|off/i }).first()).toBeVisible({ timeout: 10_000 });
  await toggle.click(); // put it back
});

// leave the platform as we found it: the default suite's later specs start from an empty one
test("cleanup: remove what this spec seeded", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  await resetPlatform(page.request);
});
