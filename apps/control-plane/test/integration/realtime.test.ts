import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWsClient } from "@nexus/testkit";
import { BackfillService } from "../../src/modules/realtime/backfill.service.js";
import type { ExecutionEventSource, WireEvent } from "../../src/modules/realtime/event-source.js";
import { RealtimeService } from "../../src/modules/realtime/realtime.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";

const PASS = "correct horse battery staple";
let h: Harness;
let rt: RealtimeService;
const store = new Map<string, WireEvent[]>();

const source: ExecutionEventSource = {
  readAfter: (id, after, limit) => Promise.resolve((store.get(id) ?? []).filter((e) => e.seq > after).slice(0, limit)),
};
const ev = (executionId: string, seq: number): WireEvent => ({ id: randomUUID(), executionId, seq, type: "step.started", at: new Date().toISOString(), actor: "runtime", payload: { index: seq } });

beforeAll(async () => {
  h = await startHarness();
  rt = h.app.get(RealtimeService);
  h.app.get(BackfillService).setSource(source);
}, 180_000);
afterAll(async () => {
  await h.stop();
});

async function authedWs(): Promise<TestWsClient> {
  const c = h.client();
  const r = await c.post("/auth/setup", { passphrase: PASS });
  const cookie = r.status === 204 ? c.sessionCookie : (await c.post("/auth/login", { passphrase: PASS }), c.sessionCookie);
  const ws = new TestWsClient(`ws://127.0.0.1:${String(h.config.port)}/api/ws`, { cookie: cookie ?? "", origin: h.origin });
  await ws.opened;
  return ws;
}

describe("WebSocket upgrade", () => {
  it("closes 4401 without a session", async () => {
    const ws = new TestWsClient(`ws://127.0.0.1:${String(h.config.port)}/api/ws`, { origin: h.origin });
    await ws.opened;
    expect((await ws.waitForClose()).code).toBe(4401);
  });
  it("closes 4403 for a foreign Origin (even with a valid session)", async () => {
    const c = h.client();
    await c.post("/auth/setup", { passphrase: PASS });
    await c.post("/auth/login", { passphrase: PASS });
    const ws = new TestWsClient(`ws://127.0.0.1:${String(h.config.port)}/api/ws`, { cookie: c.sessionCookie ?? "", origin: "http://evil.example" });
    await ws.opened;
    expect((await ws.waitForClose()).code).toBe(4403);
  });
});

describe("protocol", () => {
  it("answers ping with pong and rejects invalid frames without closing", async () => {
    const ws = await authedWs();
    ws.send({ op: "ping", id: "p1" });
    expect(await ws.waitFor((f) => f["op"] === "pong")).toMatchObject({ id: "p1" });
    ws.send({ op: "subscribe", id: "bad", topic: "nonsense" });
    expect(await ws.waitFor((f) => f["op"] === "error")).toMatchObject({ id: "bad", code: "INVALID_FRAME" });
    ws.send({ op: "ping", id: "p2" });
    await ws.waitFor((f) => f["op"] === "pong" && f["id"] === "p2");
    ws.close();
  });

  it("sends a snapshot when subscribing to a non-execution topic, then deltas", async () => {
    rt.registerSnapshotProvider("executions", () => ({ items: [] }));
    const ws = await authedWs();
    ws.send({ op: "subscribe", id: "s1", topic: "executions" });
    expect(await ws.waitFor((f) => f["op"] === "subscribed")).toMatchObject({ id: "s1", topic: "executions", snapshot: { items: [] } });
    rt.publish("executions", { id: "x", state: "queued" });
    expect(await ws.waitFor((f) => f["op"] === "event")).toMatchObject({ topic: "executions", event: { id: "x" } });
    ws.close();
  });

  it("backfills events after afterSeq in order, then backfill_complete, then live events", async () => {
    const id = randomUUID();
    store.set(id, [1, 2, 3, 4, 5].map((n) => ev(id, n)));
    const ws = await authedWs();
    ws.send({ op: "subscribe", id: "s", topic: `execution:${id}`, afterSeq: 2 });
    await ws.waitFor((f) => f["op"] === "backfill_complete");
    const seqs = ws.frames.filter((f) => f["op"] === "event").map((f) => f["seq"]);
    expect(seqs).toEqual([3, 4, 5]);
    expect(ws.frames.find((f) => f["op"] === "backfill_complete")).toMatchObject({ lastSeq: 5 });
    rt.publish(`execution:${id}`, ev(id, 6), 6);
    await ws.waitFor((f) => f["op"] === "event" && f["seq"] === 6);
    ws.close();
  });

  it("de-duplicates live events already covered by backfill and keeps order under a race", async () => {
    const id = randomUUID();
    store.set(id, [1, 2, 3].map((n) => ev(id, n)));
    // Slow the source so live events arrive while backfill is in flight.
    const slow: ExecutionEventSource = { readAfter: async (e, a, l) => { await new Promise((r) => setTimeout(r, 150)); return source.readAfter(e, a, l); } };
    h.app.get(BackfillService).setSource(slow);
    const ws = await authedWs();
    ws.send({ op: "subscribe", id: "s", topic: `execution:${id}`, afterSeq: 0 });
    await ws.waitFor((f) => f["op"] === "subscribed");
    store.get(id)?.push(ev(id, 4)); // committed during backfill…
    rt.publish(`execution:${id}`, ev(id, 3), 3); // …a duplicate of seq 3
    rt.publish(`execution:${id}`, ev(id, 4), 4); // …and a live event
    await ws.waitFor((f) => f["op"] === "backfill_complete");
    await new Promise((r) => setTimeout(r, 100));
    const seqs = ws.frames.filter((f) => f["op"] === "event").map((f) => f["seq"] as number);
    expect(seqs).toEqual([...new Set(seqs)]);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(seqs).toContain(4);
    h.app.get(BackfillService).setSource(source);
    ws.close();
  });

  it("stops delivering after unsubscribe", async () => {
    const id = randomUUID();
    const ws = await authedWs();
    ws.send({ op: "subscribe", id: "s", topic: `execution:${id}` });
    await ws.waitFor((f) => f["op"] === "backfill_complete");
    ws.send({ op: "unsubscribe", id: "u", topic: `execution:${id}` });
    await new Promise((r) => setTimeout(r, 50));
    rt.publish(`execution:${id}`, ev(id, 1), 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(ws.frames.filter((f) => f["op"] === "event")).toHaveLength(0);
    ws.close();
  });

  it("closes 4429 beyond 200 subscriptions", async () => {
    const ws = await authedWs();
    for (let i = 0; i < 201; i++) ws.send({ op: "subscribe", id: `s${String(i)}`, topic: `execution:${randomUUID()}` });
    expect((await ws.waitForClose(10_000)).code).toBe(4429);
  });
});
