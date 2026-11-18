import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncMessageSchema, invalidateAndSync, notifyInvalidate, resetSyncSender, useSyncChannel } from "../../src/shared/sync/broadcast";

/** In-memory BroadcastChannel: delivers to every other instance of the same name, like the browser does. */
class FakeChannel {
  static all = new Set<FakeChannel>();
  private readonly listeners = new Set<(ev: { data: unknown }) => void>();
  constructor(readonly name: string) { FakeChannel.all.add(this); }
  addEventListener(_t: "message", fn: (ev: { data: unknown }) => void) { this.listeners.add(fn); }
  removeEventListener(_t: "message", fn: (ev: { data: unknown }) => void) { this.listeners.delete(fn); }
  postMessage(data: unknown) { for (const c of FakeChannel.all) if (c !== this && c.name === this.name) for (const l of c.listeners) l({ data }); }
  close() { FakeChannel.all.delete(this); }
}

describe("same-browser sync channel (T019)", () => {
  beforeEach(() => { FakeChannel.all.clear(); vi.stubGlobal("BroadcastChannel", FakeChannel); resetSyncSender(); });
  afterEach(() => { vi.unstubAllGlobals(); resetSyncSender(); });

  const mount = () => {
    const qc = new QueryClient(); const spy = vi.spyOn(qc, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
    renderHook(() => { useSyncChannel(); }, { wrapper });
    return spy;
  };

  const otherTab = () => new FakeChannel("nexus.sync");

  it("a notification from another tab invalidates exactly the received keys", () => {
    const spy = mount();
    otherTab().postMessage({ type: "invalidate", keys: [["agents"], ["environments", "list"]] });
    expect(spy.mock.calls.map((c) => c[0]?.queryKey)).toEqual([["agents"], ["environments", "list"]]);
  });

  it("this tab's own notifications are not echoed back (an echo would restart in-flight refetches)", () => {
    const spy = mount();
    notifyInvalidate([["agents"]]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("other tabs receive what this tab notifies", () => {
    mount();
    const received: unknown[] = [];
    const other = otherTab(); other.addEventListener("message", (ev) => received.push(ev.data));
    notifyInvalidate([["agents"], ["environments", "list"]]);
    expect(received).toEqual([{ type: "invalidate", keys: [["agents"], ["environments", "list"]] }]);
  });

  it("malformed messages are ignored", () => {
    const spy = mount();
    const other = otherTab();
    for (const bad of [null, "x", { type: "invalidate" }, { type: "invalidate", keys: [] }, { type: "invalidate", keys: [[{ a: 1 }]] }, { type: "other", keys: [["a"]] }, { type: "invalidate", keys: [["a"]], extra: 1 }]) other.postMessage(bad);
    expect(spy).not.toHaveBeenCalled();
  });

  it("never carries data: keys with object parts are not sent", () => {
    mount();
    const received: unknown[] = [];
    const other = otherTab(); other.addEventListener("message", (ev) => received.push(ev.data));
    notifyInvalidate([["agents", { secret: "x" }]]);
    expect(received).toEqual([]);
    expect(SyncMessageSchema.safeParse({ type: "invalidate", keys: [["agents", { secret: "x" }]] }).success).toBe(false);
  });

  it("invalidateAndSync invalidates locally and notifies others", async () => {
    mount();
    const received: unknown[] = [];
    const other = otherTab(); other.addEventListener("message", (ev) => received.push(ev.data));
    const local = new QueryClient(); const localSpy = vi.spyOn(local, "invalidateQueries");
    await invalidateAndSync(local, ["agents"]);
    expect(localSpy).toHaveBeenCalledWith({ queryKey: ["agents"] });
    expect(received).toEqual([{ type: "invalidate", keys: [["agents"]] }]);
  });

  it("is a no-op when BroadcastChannel is unavailable", async () => {
    vi.unstubAllGlobals(); vi.stubGlobal("BroadcastChannel", undefined); resetSyncSender();
    expect(() => { notifyInvalidate([["agents"]]); }).not.toThrow();
    const qc = new QueryClient(); const spy = vi.spyOn(qc, "invalidateQueries");
    await invalidateAndSync(qc, ["agents"]);
    expect(spy).toHaveBeenCalledOnce();
  });
});
