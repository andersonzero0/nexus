import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NexusWs, type WsLike } from "../../src/shared/ws/client";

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
  ops(op: string, topic?: string) { return this.sent.filter((f) => f["op"] === op && (topic === undefined || f["topic"] === topic)); }
}

const ID = "0192f0a2-7d6e-7c3a-8b1e-1234567890ab";
const EXEC = `execution:${ID}` as const;
const execEvent = (seq: number) => ({ op: "event", topic: EXEC, seq, event: { seq } });

describe("NexusWs fan-out (spec 002, T017/T018)", () => {
  let sockets: FakeSocket[];
  const make = (extra: Partial<ConstructorParameters<typeof NexusWs>[0]> = {}) =>
    new NexusWs({ url: "ws://x", random: () => 1, createSocket: () => { const s = new FakeSocket(); sockets.push(s); return s; }, ...extra });
  beforeEach(() => { sockets = []; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("two handlers on one topic both receive every event, with one subscribe frame", () => {
    const ws = make(); const a: unknown[] = []; const b: unknown[] = [];
    ws.connect(); sockets[0]?.open();
    ws.subscribe("environments", (e) => a.push(e)); ws.subscribe("environments", (e) => b.push(e));
    sockets[0]?.push({ op: "event", topic: "environments", event: { n: 1 } }); sockets[0]?.push({ op: "event", topic: "environments", event: { n: 2 } });
    expect(a).toEqual([{ n: 1 }, { n: 2 }]); expect(b).toEqual(a);
    expect(sockets[0]?.ops("subscribe", "environments")).toHaveLength(1);
  });

  it("unsubscribe is sent only when the last handler leaves, and a repeated unsubscribe is harmless", () => {
    const ws = make(); ws.connect(); sockets[0]?.open();
    const off1 = ws.subscribe("resources", () => undefined); const off2 = ws.subscribe("resources", () => undefined);
    off1(); off1();
    expect(sockets[0]?.ops("unsubscribe")).toHaveLength(0);
    off2();
    expect(sockets[0]?.ops("unsubscribe", "resources")).toHaveLength(1);
  });

  it("reconnect re-subscribes each topic once, however many handlers share it", () => {
    const ws = make(); ws.connect(); sockets[0]?.open();
    ws.subscribe("environments", () => undefined); ws.subscribe("environments", () => undefined); ws.subscribe("resources", () => undefined);
    sockets[0]?.drop(); vi.advanceTimersByTime(600); sockets[1]?.open();
    expect(sockets[1]?.ops("subscribe", "environments")).toHaveLength(1);
    expect(sockets[1]?.ops("subscribe", "resources")).toHaveLength(1);
  });

  it("seq de-duplication and gap fill are per topic and shared by every handler", async () => {
    const fetchEventsAfter = vi.fn().mockResolvedValue([{ seq: 2 }, { seq: 3 }]);
    const ws = make({ fetchEventsAfter }); const a: number[] = []; const b: number[] = [];
    ws.connect(); sockets[0]?.open();
    ws.subscribe(EXEC, (_e, s) => a.push(s ?? -1)); ws.subscribe(EXEC, (_e, s) => b.push(s ?? -1));
    sockets[0]?.push(execEvent(1)); sockets[0]?.push(execEvent(1)); sockets[0]?.push(execEvent(4));
    await vi.runAllTimersAsync();
    expect(fetchEventsAfter).toHaveBeenCalledTimes(1);
    expect(a).toEqual([1, 2, 3, 4]); expect(b).toEqual([1, 2, 3, 4]);
  });

  it("a late subscriber receives the cached last snapshot; earlier ones got it live", () => {
    const ws = make(); const early = vi.fn(); const late = vi.fn();
    ws.connect(); sockets[0]?.open();
    ws.subscribe("executions", () => undefined, early);
    sockets[0]?.push({ op: "subscribed", id: "c1", topic: "executions", snapshot: { items: [1] } });
    ws.subscribe("executions", () => undefined, late);
    expect(early).toHaveBeenCalledWith({ items: [1] }); expect(late).toHaveBeenCalledWith({ items: [1] });
    expect(sockets[0]?.ops("subscribe", "executions")).toHaveLength(1);
  });

  it("a handler that throws does not starve the others", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ws = make(); const got = vi.fn();
    ws.connect(); sockets[0]?.open();
    ws.subscribe("approvals", () => { throw new Error("boom"); }); ws.subscribe("approvals", got);
    sockets[0]?.push({ op: "event", topic: "approvals", event: { x: 1 } });
    expect(got).toHaveBeenCalledOnce(); spy.mockRestore();
  });
});
