import type { LiveState } from "./activity";
import { describeBlock, describePort } from "./describe";
import type { Block } from "./types";

/**
 * Overlays live work (activity, "in use", approval pins) on the blocks derived from the lists. Pure; blocks that nothing touches are
 * returned as the same object so memoized nodes do not re-render.
 */
export function applyLive(blocks: readonly Block[], live: LiveState): Block[] {
  return blocks.map((b): Block => {
    if (b.kind === "agent") {
      const activity = live.activityByAgent.get(b.id) ?? null;
      const pin = live.pinsByAgent.get(b.id) ?? null;
      if (!activity && !pin && !b.activity && !b.pin) return b;
      return { ...b, activity, pin };
    }
    if (b.kind === "resource") {
      const inUse = live.inUse.has(b.id);
      const pin = live.pinsByResource.get(b.id) ?? null;
      if (!inUse && !pin && !b.inUse && !b.pin) return b;
      return { ...b, inUse, pin };
    }
    const ports = b.ports.map((p) => {
      const inUse = live.inUse.has(p.resourceId);
      const pin = live.pinsByResource.get(p.resourceId) ?? null;
      const pendingApprovals = pin?.count ?? 0;
      if (inUse === p.inUse && pendingApprovals === p.pendingApprovals && (pin?.count ?? 0) === (p.pin?.count ?? 0) && (pin?.approvalIds.join() ?? "") === (p.pin?.approvalIds.join() ?? "")) return p;
      const next = { ...p, inUse, pendingApprovals, pin };
      return { ...next, a11yLabel: describePort(next) };
    });
    if (ports.every((p, i) => p === b.ports[i])) return b;
    const next = { ...b, ports };
    return { ...next, a11yLabel: describeBlock(next) };
  });
}
