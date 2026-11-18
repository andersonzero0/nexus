import { describe, expect, it } from "vitest";
import type { BlockKey } from "../../src/features/workspace/model/arrangement-schema";
import { DEFAULT_SIZE, autoLayout, type Box, type LayoutNode } from "../../src/features/workspace/model/layout";
import { findFreeSlot } from "../../src/features/workspace/model/placement";

const key = (kind: string, n: number): BlockKey => `${kind}:0192f0a2-7d6e-7c3a-8b1e-${n.toString(16).padStart(12, "0")}`;
const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

describe("autoLayout (T040)", () => {
  const nodes: LayoutNode[] = [
    ...[1, 2, 3].map((n): LayoutNode => ({ key: key("agent", n), size: DEFAULT_SIZE.agent, column: 0 })),
    ...[1, 2].map((n): LayoutNode => ({ key: key("env", n), size: DEFAULT_SIZE.environment, column: 1 })),
    { key: key("res", 1), size: DEFAULT_SIZE.resource, column: 1 },
  ];
  const pos = autoLayout(nodes, [{ from: key("agent", 1), to: key("env", 1) }]);
  const box = (n: LayoutNode): Box => ({ ...(pos[n.key] as { x: number; y: number }), ...n.size });

  it("puts agents left of machines and resources", () => {
    const agentsRight = Math.max(...nodes.filter((n) => n.column === 0).map((n) => box(n).x + box(n).w));
    const othersLeft = Math.min(...nodes.filter((n) => n.column === 1).map((n) => box(n).x));
    expect(agentsRight).toBeLessThanOrEqual(othersLeft);
  });

  it("never overlaps two blocks", () => {
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) expect(overlap(box(nodes[i] as LayoutNode), box(nodes[j] as LayoutNode)), `${String(i)}/${String(j)}`).toBe(false);
  });

  it("positions every node with finite integers", () => {
    for (const n of nodes) { const p = pos[n.key]; expect(Number.isInteger(p?.x) && Number.isInteger(p?.y)).toBe(true); }
  });

  it("handles an empty and a single-node graph", () => {
    expect(autoLayout([])).toEqual({});
    expect(Object.keys(autoLayout([nodes[0] as LayoutNode]))).toHaveLength(1);
  });
});

describe("findFreeSlot (T040)", () => {
  const size = { w: 240, h: 120 };
  it("returns the preferred spot when free", () => {
    expect(findFreeSlot([], size, { x: 10, y: 20 })).toEqual({ x: 10, y: 20 });
  });
  it("never intersects an existing box plus margin and never needs to move existing blocks", () => {
    const existing: Box[] = [];
    for (let i = 0; i < 30; i++) {
      const p = findFreeSlot(existing, size, { x: 0, y: 0 });
      const b = { ...p, ...size };
      for (const e of existing) expect(overlap({ x: b.x - 32, y: b.y - 32, w: b.w + 64, h: b.h + 64 }, e)).toBe(false);
      existing.push(b);
    }
    expect(existing).toHaveLength(30);
  });
  it("finds a slot even when the preferred column is full", () => {
    const wall: Box[] = Array.from({ length: 200 }, (_, i) => ({ x: 0, y: i * 40, w: 240, h: 40 }));
    const p = findFreeSlot(wall, size, { x: 0, y: 0 });
    expect(overlap({ ...p, ...size }, { x: 0, y: 0, w: 240, h: 8000 })).toBe(false);
  });
});
