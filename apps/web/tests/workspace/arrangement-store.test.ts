import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyArrangement, serializeArrangement, type BlockKey } from "../../src/features/workspace/model/arrangement-schema";
import { ArrangementStore, NOT_REMEMBERED_NOTICE, WORKSPACE_KEY, type StorageLike } from "../../src/features/workspace/model/arrangement-store";

const A = `agent:0192f0a2-7d6e-7c3a-8b1e-000000000001` as BlockKey;
const B = `env:0192f0a2-7d6e-7c3a-8b1e-000000000002` as BlockKey;

class MemStorage implements StorageLike {
  data = new Map<string, string>();
  writes = 0;
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.writes++; this.data.set(k, v); }
}

describe("ArrangementStore (T038)", () => {
  let storage: MemStorage; let clock: number;
  const now = () => new Date(clock);
  const make = (extra: Partial<ConstructorParameters<typeof ArrangementStore>[0]> = {}) => new ArrangementStore({ storage: () => storage, now, ...extra });
  beforeEach(() => { vi.useFakeTimers(); storage = new MemStorage(); clock = Date.parse("2026-11-17T12:00:00Z"); });
  afterEach(() => { vi.useRealTimers(); });

  it("a missing key gives an empty arrangement and asks for an automatic layout", () => {
    const s = make();
    expect(s.hasStored).toBe(false);
    expect(s.getSnapshot().blocks).toEqual({});
  });

  it.each([["invalid JSON", "{nope"], ["schema failure", JSON.stringify({ version: 1, viewport: { x: 0, y: 0, zoom: 99 } })]])("%s is discarded with a console warning", (_n, raw) => {
    storage.data.set(WORKSPACE_KEY, raw);
    const warn = vi.fn();
    const s = make({ warn });
    expect(warn).toHaveBeenCalledWith("workspace arrangement discarded", expect.anything());
    expect(s.hasStored).toBe(false);
    expect(s.getSnapshot().blocks).toEqual({});
  });

  it("reads a valid stored arrangement", () => {
    storage.data.set(WORKSPACE_KEY, serializeArrangement({ ...emptyArrangement(now()), blocks: { [A]: { x: 5, y: 6 } } }));
    const s = make();
    expect(s.hasStored).toBe(true);
    expect(s.getSnapshot().blocks[A]).toEqual({ x: 5, y: 6 });
  });

  it("debounces writes by 300 ms and flushes immediately on demand (pagehide)", () => {
    const s = make();
    s.setBlockPosition(A, { x: 1, y: 1 }); s.setBlockPosition(A, { x: 2, y: 2 });
    vi.advanceTimersByTime(299); expect(storage.writes).toBe(0);
    vi.advanceTimersByTime(2); expect(storage.writes).toBe(1);
    s.setViewport({ x: 3, y: 3, zoom: 1.5 });
    s.flush(); expect(storage.writes).toBe(2);
    vi.advanceTimersByTime(1000); expect(storage.writes).toBe(2);
    expect(JSON.parse(storage.data.get(WORKSPACE_KEY) ?? "{}")).toMatchObject({ viewport: { zoom: 1.5 }, blocks: { [A]: { x: 2, y: 2 } } });
  });

  it("a throwing storage keeps the layout in memory and tells the person once", () => {
    const onNotice = vi.fn();
    const s = make({ storage: () => ({ getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("quota"); } }), onNotice });
    s.setBlockPosition(A, { x: 1, y: 1 }); s.flush();
    s.setBlockPosition(B, { x: 2, y: 2 }); s.flush();
    expect(onNotice).toHaveBeenCalledOnce();
    expect(onNotice).toHaveBeenCalledWith(NOT_REMEMBERED_NOTICE);
    expect(Object.keys(s.getSnapshot().blocks)).toHaveLength(2);
  });

  it("a storage event applies only when newer and nothing is being dragged or edited", () => {
    const s = make();
    s.setBlockPosition(A, { x: 1, y: 1 });
    const newer = (x: number, ms: number) => serializeArrangement({ ...emptyArrangement(new Date(clock + ms)), blocks: { [A]: { x, y: 0 } } });
    expect(s.applyExternal(newer(9, -1000))).toBe(false);   // older: ignored
    expect(s.getSnapshot().blocks[A]?.x).toBe(1);
    s.setBusy(true);
    expect(s.applyExternal(newer(9, 5000))).toBe(false);    // mid-drag: ignored
    s.setBusy(false);
    expect(s.applyExternal("garbage")).toBe(false);
    expect(s.applyExternal(newer(9, 5000))).toBe(true);
    expect(s.getSnapshot().blocks[A]?.x).toBe(9);
  });

  it("prunes a block only after two consecutive successful fetches without its entity", () => {
    const s = make();
    s.setBlockPositions({ [A]: { x: 1, y: 1 }, [B]: { x: 2, y: 2 } });
    expect(s.reconcile(new Set([B]), true)).toEqual([]);       // first miss
    expect(s.reconcile(new Set([B]), false)).toEqual([]);      // failed fetch: neither counts nor resets
    expect(s.reconcile(new Set([A, B]), true)).toEqual([]);    // reappeared: counter reset
    expect(s.reconcile(new Set([B]), true)).toEqual([]);
    expect(s.reconcile(new Set([B]), true)).toEqual([A]);      // second consecutive miss
    expect(Object.keys(s.getSnapshot().blocks)).toEqual([B]);
  });

  it("annotations are never pruned and no server data is ever written", () => {
    const s = make();
    s.setAnnotations([{ kind: "note", id: crypto.randomUUID(), x: 0, y: 0, z: 0, color: "sun", w: 120, h: 80, text: "mine" }]);
    s.setBlockPosition(A, { x: 1, y: 1 });
    s.reconcile(new Set(), true); s.reconcile(new Set(), true);
    s.flush();
    expect(s.getSnapshot().annotations).toHaveLength(1);
    const stored = storage.data.get(WORKSPACE_KEY) ?? "";
    expect(Object.keys(JSON.parse(stored) as object).sort()).toEqual(["annotations", "annotationsHidden", "blocks", "panelWidth", "updatedAt", "version", "viewport"]);
  });

  it("notifies subscribers on every change", () => {
    const s = make(); const fn = vi.fn(); const off = s.subscribe(fn);
    s.setPanelWidth(600); s.setAnnotationsHidden(true);
    expect(fn).toHaveBeenCalledTimes(2); off(); s.setPanelWidth(700);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
