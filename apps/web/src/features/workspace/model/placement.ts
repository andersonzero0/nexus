import { DEFAULT_SIZE, type Box, type Size } from "./layout";
import type { Block } from "./types";

const MARGIN = 32;
const STEP = 40;

const intersects = (a: Box, b: Box, margin: number): boolean => a.x < b.x + b.w + margin && a.x + a.w + margin > b.x && a.y < b.y + b.h + margin && a.y + a.h + margin > b.y;

/**
 * Free-slot finder for items that arrive later: starts at the preferred spot (the kind's column) and scans downwards, then
 * outwards, for the first box that does not intersect any existing box plus a margin. Never moves existing blocks.
 */
export function findFreeSlot(existing: readonly Box[], size: Size, preferred: { x: number; y: number }): { x: number; y: number } {
  const free = (x: number, y: number): boolean => !existing.some((b) => intersects({ x, y, ...size }, b, MARGIN));
  if (free(preferred.x, preferred.y)) return { x: preferred.x, y: preferred.y };
  for (let ring = 0; ring < 400; ring++) {
    const dx = ring === 0 ? 0 : (ring % 2 === 0 ? 1 : -1) * Math.ceil(ring / 2) * (size.w + MARGIN);
    for (let row = 0; row < 400; row++) {
      const y = preferred.y + row * STEP;
      if (free(preferred.x + dx, y)) return { x: preferred.x + dx, y };
    }
  }
  return { x: preferred.x, y: preferred.y + existing.length * (size.h + MARGIN) };
}

/** Bounding box of everything placed so far (used to pick the kind's column). */
export function columnX(existing: readonly Box[], fallback: number): number {
  if (existing.length === 0) return fallback;
  return Math.min(...existing.map((b) => b.x));
}

/** Footprint estimate of a block (a machine grows with its resource ports, and with its thumbnail while it runs). */
export function estimateSize(b: Block): Size {
  if (b.kind === "environment") return { w: DEFAULT_SIZE.environment.w, h: DEFAULT_SIZE.environment.h + 34 * b.ports.length + (b.status === "running" ? 100 : 0) };
  return DEFAULT_SIZE[b.kind];
}
