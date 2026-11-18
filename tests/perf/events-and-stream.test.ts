import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type WebSocketType from "ws";
import { seedRunningDesktopEnvironment, TestWsClient, type TestApiClient } from "../../packages/testkit/src/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../apps/control-plane/src/infra/crypto/crypto.service.js";
import { callEnvAgent } from "../../apps/control-plane/src/modules/adapters/env-agent.http.js";
import { EventWriterService } from "../../apps/control-plane/src/modules/executions/event-writer.service.js";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";
import { FakeRuntime } from "../../apps/control-plane/test/helpers/fake-runtime.js";
import { createAgent, loggedInClient, scriptedProvider, submit } from "../../apps/control-plane/test/helpers/scenario.js";
import { desktopImageBuilt, startRealDesktop, type RealDesktop } from "../../apps/control-plane/test/helpers/real-desktop.js";

// `ws` is a dependency of the control plane, not of the repository root.
const WebSocket = createRequire(resolve(process.cwd(), "apps/control-plane/package.json"))("ws") as typeof WebSocketType;

/**
 * T128. Budgets are the spec's: event commit → UI ≤ 2 s p95 (SC-004); under the SC-005 fixed profile (loopback, 1280×720,
 * `balanced`, one visual session, no proxy) live-view lag ≤ 1 s and the screenshot fallback ≤ 5 s.
 *
 * What is measured here is the server and wire half of each budget. The rendering half (WS frame → DOM, and the fallback
 * banner appearing within 5 s of the stream going down) is asserted in `tests/e2e/us2-live-monitor.spec.ts`.
 */
const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(xs.length * 0.95) - 1)] ?? Number.NaN;

let h: Harness;
let c: TestApiClient;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
}, 120_000);
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

describe("SC-004: event commit → client", () => {
  it("delivers committed execution events over the WebSocket within 2 s at p95", async () => {
    const agent = await createAgent(c, await scriptedProvider(c));
    const executionId = await submit(c, agent.id);
    const ws = new TestWsClient(`ws://127.0.0.1:${String(h.config.port)}/api/ws`, { cookie: c.sessionCookie ?? "", origin: h.origin });
    await ws.opened;
    ws.send({ op: "subscribe", id: "s", topic: `execution:${executionId}`, afterSeq: 0 });
    await ws.waitFor((f) => f["op"] === "backfill_complete", 10_000);
    const writer = h.app.get(EventWriterService);
    const latencies: number[] = [];
    for (let i = 0; i < 100; i++) {
      const marker = `perf-${randomUUID()}`;
      const started = performance.now();
      await writer.run((ctx) => ctx.emit(executionId, { type: "warning", actor: "platform", payload: { code: "perf", message: marker } }));
      await ws.waitFor((f) => f["op"] === "event" && JSON.stringify(f["event"]).includes(marker), 5000);
      latencies.push(performance.now() - started);
    }
    ws.close();
    expect(latencies).toHaveLength(100);
    expect(p95(latencies)).toBeLessThanOrEqual(2000);
    console.info(`SC-004 commit→WS p95 ${p95(latencies).toFixed(1)} ms (max ${Math.max(...latencies).toFixed(1)} ms)`);
  });
});

describe.skipIf(!desktopImageBuilt)("SC-005: real desktop at 1280×720, balanced, one session", () => {
  let desktop: RealDesktop;
  let rt: FakeRuntime;
  let env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;

  beforeAll(async () => {
    desktop = await startRealDesktop();
    rt = new FakeRuntime(h.dataDir);
    await rt.start();
    const crypto = h.app.get<CryptoService>(CRYPTO);
    env = await seedRunningDesktopEnvironment(h.sql, { name: "perf-env", secrets: { envAgentToken: desktop.token, streamPassword: desktop.streamPassword, streamMasterToken: desktop.masterToken }, seal: (p) => crypto.encrypt(p) });
    rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
    rt.endpoints = { envAgentUrl: desktop.envAgentUrl, streamUrl: desktop.envAgentUrl.replace(":7801", ":3000") };
  }, 150_000);
  afterAll(async () => {
    (desktop as RealDesktop | undefined)?.stop();
    await (rt as FakeRuntime | undefined)?.stop();
  });

  it("serves the screenshot fallback within 5 s at p95", async () => {
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const started = performance.now();
      const r = await fetch(`${h.origin}/api/environments/${env.id}/screenshot`, { headers: { cookie: c.sessionCookie ?? "" } });
      const bytes = (await r.arrayBuffer()).byteLength;
      times.push(performance.now() - started);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("image/webp");
      expect(bytes).toBeGreaterThan(100); // a near-empty desktop compresses to a few hundred bytes
    }
    expect(p95(times)).toBeLessThanOrEqual(5000);
    console.info(`SC-005 screenshot fallback p95 ${p95(times).toFixed(0)} ms`);
  });

  it("shows a change on the screen in the live stream within 1 s", async () => {
    const agent = (path: string, method: "GET" | "POST", body?: unknown) => callEnvAgent(desktop.envAgentUrl, desktop.token, method, path, body, 10_000);
    expect((await agent("/browser/ensure", "POST", {})).status).toBe(200);
    await new Promise((r) => setTimeout(r, 4000)); // let the browser window settle
    // keyboard input goes to the focused window: click the browser first, as an agent (or a person) would, instead of relying on where the pointer happens to rest
    expect((await agent("/desktop/input", "POST", { action: "click", x: 600, y: 400 })).status).toBe(200);
    const sessionCookie = c.sessionCookie ?? "";
    const s = await fetch(`${h.baseUrl}/environments/${env.id}/stream/session`, { method: "POST", headers: { cookie: sessionCookie, origin: h.origin, "x-nexus-csrf": "1", "content-type": "application/json" }, body: JSON.stringify({ mode: "view" }) });
    const session = (await s.json()) as { streamPath: string; token: string };
    const ws = new WebSocket(`${h.origin.replace("http", "ws")}${session.streamPath}api/websockets`, ["selkies"], { headers: { cookie: `${sessionCookie}; nexus_stream=${session.token}`, origin: h.origin } });
    // The encoder streams continuously; an idle screen yields tiny frames and a change yields a clearly larger one.
    const frames: Array<{ at: number; size: number }> = [];
    ws.on("message", (d, bin) => {
      if (bin) frames.push({ at: performance.now(), size: (d as Buffer).length });
    });
    try {
      await new Promise<void>((resolve, reject) => { ws.once("open", () => { resolve(); }); ws.once("error", reject); });
      // what the stock client sends on connect: its settings (the proxy applies the balanced quality), then the video start
      ws.send('SETTINGS,{"framerate":60,"video_crf":10}');
      ws.send("START_VIDEO");
      await new Promise((r) => setTimeout(r, 3000));
      expect(frames.length, "the stream delivered no video").toBeGreaterThan(0);
      const idleMax = (): number => Math.max(0, ...frames.filter((f) => performance.now() - f.at < 1500).map((f) => f.size));
      const lags: number[] = [];
      for (const text of ["a", "b", "c", "d", "e"]) {
        await agent("/desktop/input", "POST", { action: "key", keys: ["ctrl+l"] });
        await new Promise((r) => setTimeout(r, 1500));
        const threshold = Math.max(400, idleMax() * 3);
        const changedAt = performance.now();
        const mark = frames.length;
        await agent("/desktop/input", "POST", { action: "type", text });
        let hit: { at: number; size: number } | undefined;
        while (!hit && performance.now() < changedAt + 5000) {
          hit = frames.slice(mark).find((f) => f.size > threshold);
          if (!hit) await new Promise((r) => setTimeout(r, 10));
        }
        expect(hit, `no frame above ${String(threshold)} bytes arrived after the screen changed`).toBeDefined();
        lags.push((hit?.at ?? 0) - changedAt);
        await new Promise((r) => setTimeout(r, 1000));
      }
      console.info(`SC-005 live-view lag p95 ${p95(lags).toFixed(0)} ms (samples ${lags.map((l) => l.toFixed(0)).join(", ")})`);
      expect(p95(lags)).toBeLessThanOrEqual(1000);
    } finally {
      ws.terminate();
    }
  }, 120_000);
});
