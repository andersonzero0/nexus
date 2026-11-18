import dagre from "@dagrejs/dagre";
import type { BlockKey } from "./arrangement-schema";

/** Block footprint used for layout and placement (flow coordinates). Real sizes come from the node components. */
export interface Size {
  readonly w: number;
  readonly h: number;
}
export interface Box extends Size {
  readonly x: number;
  readonly y: number;
}
export const DEFAULT_SIZE: Readonly<Record<"agent" | "environment" | "resource", Size>> = { agent: { w: 240, h: 120 }, environment: { w: 320, h: 260 }, resource: { w: 240, h: 100 } };

export interface LayoutNode {
  readonly key: BlockKey;
  readonly size: Size;
  readonly column: 0 | 1;
}
export interface LayoutEdge {
  readonly from: BlockKey;
  readonly to: BlockKey;
}

/** First layout and "Tidy up": agents on the left, machines/resources to their right, connected blocks aligned (dagre, left-to-right). */
export function autoLayout(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[] = []): Record<BlockKey, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 48, ranksep: 140, marginx: 40, marginy: 40 });
  g.setDefaultEdgeLabel(() => ({}));
  const keys = new Set(nodes.map((n) => n.key));
  for (const n of nodes) g.setNode(n.key, { width: n.size.w, height: n.size.h });
  for (const e of edges) if (keys.has(e.from) && keys.has(e.to)) g.setEdge(e.from, e.to);
  // Keep the kinds in their columns even without edges: invisible rank edges from a column-0 anchor.
  const left = nodes.filter((n) => n.column === 0);
  const right = nodes.filter((n) => n.column === 1);
  const first = left[0];
  if (first) for (const r of right) if (!edges.some((e) => e.to === r.key)) g.setEdge(first.key, r.key, { minlen: 1 });
  dagre.layout(g);
  const out: Record<string, { x: number; y: number }> = {};
  for (const n of nodes) {
    const p = g.node(n.key) as { x: number; y: number };
    out[n.key] = { x: Math.round(p.x - n.size.w / 2), y: Math.round(p.y - n.size.h / 2) };
  }
  return out;
}
