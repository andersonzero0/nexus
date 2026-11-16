import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NexusWs, backoffDelay, type WsLike } from "../src/shared/ws/client";

class FakeSocket implements WsLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  send(d: string) { this.sent.push(JSON.parse(d) as Record<string, unknown>); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
  push(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

const ID = "0192f0a2-7d6e-7c3a-8b1e-1234567890ab";
const TOPIC = `execution:${ID}` as const;
const ev = (seq: number) => ({ op: "event", topic: TOPIC, seq, event: { seq } });

describe("backoffDelay", () => {
  it("grows exponentially from 0.5 s and caps at 10 s, with jitter", () => {
    expect(backoffDelay(0, () => 1)).toBe(500);
    expect(backoffDelay(1, () => 1)).toBe(1000);
    expect(backoffDelay(4, () => 1)).toBe(8000);
    expect(backoffDelay(10, () => 1)).toBe(10_000);
    expect(backoffDelay(10, () => 0)).toBe(5000);
    expect(backoffDelay(0, () => 0)).toBeGreaterThanOrEqual(250);
  });
});

describe("NexusWs", () => {
  let sockets: FakeSocket[];
  const make = (extra: Partial<ConstructorParameters<typeof NexusWs>[0]> = {}) =>
    new NexusWs({ url: "ws://x", random: () => 1, createSocket: () => { const s = new FakeSocket(); sockets.push(s); return s; }, ...extra });
  beforeEach(() => { sockets = []; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("de-duplicates events by seq", () => {
    const ws = make(); const got: number[] = [];
    ws.connect(); ws.subscribe(TOPIC, (_e, s) => got.push(s ?? -1)); sockets[0]?.open();
    sockets[0]?.push(ev(1)); sockets[0]?.push(ev(2)); sockets[0]?.push(ev(2)); sockets[0]?.push(ev(1));
    expect(got).toEqual([1, 2]);
  });

  it("reconnects with backoff, shows reconnecting, and resubscribes with afterSeq", () => {
    const ws = make(); const states: string[] = [];
    ws.onState((s) => states.push(s));
    ws.connect(); ws.subscribe(TOPIC, () => undefined); sockets[0]?.open();
    sockets[0]?.push(ev(1)); sockets[0]?.push(ev(2));
    sockets[0]?.drop();
    expect(ws.state).toBe("reconnecting");
    vi.advanceTimersByTime(499); expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(2); expect(sockets).toHaveLength(2);
    sockets[1]?.open();
    expect(sockets[1]?.sent.at(-1)).toMatchObject({ op: "subscribe", topic: TOPIC, afterSeq: 2 });
    expect(states).toContain("reconnecting");
    expect(ws.state).toBe("open");
  });

  it("fills a detected gap over REST before delivering the later event", async () => {
    const fetchEventsAfter = vi.fn().mockResolvedValue([{ seq: 2 }, { seq: 3 }]);
    const ws = make({ fetchEventsAfter }); const got: number[] = [];
    ws.connect(); ws.subscribe(TOPIC, (_e, s) => got.push(s ?? -1)); sockets[0]?.open();
    sockets[0]?.push(ev(1)); sockets[0]?.push(ev(4));
    await vi.runAllTimersAsync();
    expect(fetchEventsAfter).toHaveBeenCalledWith(ID, 1);
    expect(got).toEqual([1, 2, 3, 4]);
  });

  it("does not reconnect after 4401 and reports unauthenticated", () => {
    const onUnauthenticated = vi.fn(); const ws = make({ onUnauthenticated });
    ws.connect(); sockets[0]?.open(); sockets[0]?.drop(4401);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1); expect(onUnauthenticated).toHaveBeenCalledOnce(); expect(ws.state).toBe("closed");
  });

  it("passes snapshots for non-execution topics", () => {
    const ws = make(); const snap = vi.fn();
    ws.connect(); ws.subscribe("executions", () => undefined, snap); sockets[0]?.open();
    sockets[0]?.push({ op: "subscribed", id: "c1", topic: "executions", snapshot: { items: [] } });
    expect(snap).toHaveBeenCalledWith({ items: [] });
  });
});
