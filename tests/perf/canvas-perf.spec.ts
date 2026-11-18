import { expect, test, type Page } from "@playwright/test";
import { LARGE, SMALL, build, install } from "./fixtures/workspace-fixture.ts";

// SC-007: p95 frame time ≤ 20 ms and no frame > 100 ms while dragging, panning and zooming 100 blocks / 200 connections.
// SC-011: an interactive canvas within 2 s with the small profile (3 agents, 2 machines).

async function startRecording(page: Page): Promise<void> {
  page.on("console", (m) => { if (m.text().startsWith("LOAF")) console.log(m.text()); });
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __long: number[]; __stop: boolean };
    w.__frames = [];
    w.__long = [];
    w.__stop = false;
    let last = performance.now();
    const tick = (t: number): void => {
      w.__frames.push(t - last);
      last = t;
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          w.__long.push(e.duration);
          if (e.duration > 100) console.log("LOAF", JSON.stringify({ d: e.duration, scripts: ((e as unknown as { scripts?: Array<{ invoker: string; sourceURL: string; sourceFunctionName: string; duration: number }> }).scripts ?? []).map((x) => `${x.invoker}|${x.sourceFunctionName}|${x.sourceURL.split('/').slice(-1)[0] ?? ''}|${x.duration.toFixed(0)}`), render: (e as unknown as { renderStart?: number; startTime: number; styleAndLayoutStart?: number }).renderStart, style: (e as unknown as { styleAndLayoutStart?: number }).styleAndLayoutStart, start: e.startTime }));
        }
      }).observe({ type: "long-animation-frame", buffered: false });
    } catch {
      /* the observer type is not available: rAF deltas still decide */
    }
  });
}
async function stopRecording(page: Page): Promise<{ p95: number; max: number; frames: number; longest: number }> {
  return page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __long: number[]; __stop: boolean };
    w.__stop = true;
    const frames = w.__frames.slice(2).sort((a, b) => a - b);
    const p95 = frames[Math.min(frames.length - 1, Math.floor(frames.length * 0.95))] ?? 0;
    return { p95, max: frames[frames.length - 1] ?? 0, frames: frames.length, longest: Math.max(0, ...w.__long) };
  });
}

test("100 blocks / 200 connections: p95 frame ≤ 20 ms and no frame over 100 ms while dragging, panning and zooming (SC-007)", async ({ page }) => {
  const fixture = build(LARGE);
  expect(fixture.blocks).toBe(100);
  expect(fixture.connections).toBe(200);
  await install(page, fixture);
  await page.goto("/");
  await expect(page.getByTestId("block-agent").first()).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Fit everything" }).click();
  await page.waitForTimeout(1200);
  const canvas = await page.getByTestId("workspace-canvas").boundingBox();
  if (!canvas) throw new Error("no canvas");
  const cx = canvas.x + canvas.width / 2;
  const cy = canvas.y + canvas.height / 2;

  // measured BEFORE recording: Playwright's own layout queries must not count as frames of the page
  const b = await page.getByTestId("block-agent").first().boundingBox();
  if (!b) throw new Error("no block");

  await startRecording(page);
  // drag a block
  await page.mouse.move(b.x + b.width / 2, b.y + 14);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) await page.mouse.move(b.x + b.width / 2 + i * 6, b.y + 14 + i * 3);
  await page.mouse.up();
  // pan: drag the empty background
  await page.mouse.move(canvas.x + 40, canvas.y + canvas.height - 60);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) await page.mouse.move(canvas.x + 40 + i * 12, canvas.y + canvas.height - 60 - i * 4);
  await page.mouse.up();
  // zoom in and out with the wheel
  await page.mouse.move(cx, cy);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
  }
  for (let i = 0; i < 12; i++) {
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 120);
    await page.keyboard.up("Control");
  }
  const m = await stopRecording(page);
  console.log(`PERF large: frames=${String(m.frames)} p95=${m.p95.toFixed(1)}ms max=${m.max.toFixed(1)}ms longest-animation-frame=${m.longest.toFixed(1)}ms`);
  expect(m.frames).toBeGreaterThan(30);
  expect(m.p95, "p95 frame time").toBeLessThanOrEqual(20);
  expect(m.max, "slowest frame").toBeLessThanOrEqual(100);
});

test("an interactive canvas within 2 s with 3 agents and 2 machines (SC-011)", async ({ page }) => {
  await install(page, build(SMALL));
  await page.goto("/"); // warm-up: the dev server compiles on first use, which is not what is measured
  await expect(page.getByTestId("block-agent").first()).toBeVisible({ timeout: 60_000 });
  await page.reload();
  const t0 = Date.now();
  await page.goto("/");
  await expect(page.getByTestId("block-agent").first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: "New…" })).toBeEnabled();
  await expect(page.getByTestId("block-environment").first()).toBeVisible();
  const ms = Date.now() - t0;
  console.log(`PERF small: interactive in ${String(ms)} ms`);
  expect(ms).toBeLessThanOrEqual(2000);
});
