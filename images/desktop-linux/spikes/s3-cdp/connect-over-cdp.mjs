// Spike S3: Playwright drives the Chromium that is visible on the Selkies display, through the CDP proxy.
import { chromium } from "@playwright/test";
const endpoint = process.argv[2];
const browser = await chromium.connectOverCDP(endpoint);
const ctx = browser.contexts()[0] ?? (await browser.newContext());
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.setContent("<title>nexus-s3</title><h1 id=x>hello from playwright</h1>");
const text = await page.locator("#x").innerText();
const shot = await page.screenshot();
console.log(JSON.stringify({ ok: text === "hello from playwright", title: await page.title(), screenshotBytes: shot.length, browserVersion: browser.version() }));
await browser.close();
