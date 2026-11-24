import type { ExecutionEvent, ResourceSummary } from "@nexus/contracts";

export const VISUAL_RESOURCE_TYPES: readonly string[] = ["desktop", "browser"];

export interface VisualTarget {
  /** Environment whose desktop the Live View streams. */
  readonly environmentId: string;
  readonly desktopResourceId: string | null;
  /** Desktop and browser resources of that environment the execution may use or used. */
  readonly resourceIds: readonly string[];
}

const isVisual = (r: ResourceSummary): boolean => VISUAL_RESOURCE_TYPES.includes(r.type) && r.originKind === "environment" && r.originId !== null;

/** Resource ids the execution may use (its scope) or demonstrably used (events). */
export function usedResourceIds(resourceScope: readonly string[], events: readonly ExecutionEvent[]): Set<string> {
  const ids = new Set(resourceScope);
  for (const e of events) {
    if (e.type === "resource.in_use" || e.type === "resource.acquired" || e.type === "input.activity" || e.type === "visual.captured") {
      if (e.payload.resourceId !== undefined) ids.add(e.payload.resourceId); // an image can come from a tool that has no resource (MCP)
    }
  }
  return ids;
}

/**
 * The visual pane exists only when the execution touches a visual resource (US2-AS5). Returns null otherwise, so the
 * monitor lays out as timeline only.
 */
export function visualTarget(resourceScope: readonly string[], events: readonly ExecutionEvent[], resources: readonly ResourceSummary[]): VisualTarget | null {
  const used = usedResourceIds(resourceScope, events);
  const visual = resources.filter((r) => used.has(r.id) && isVisual(r));
  const first = visual[0];
  if (!first?.originId) return null;
  // A run that spans several environments follows the agent: the most recently used visual resource wins.
  let environmentId = first.originId;
  for (const e of events) {
    if (e.type !== "resource.in_use") continue;
    const originId = visual.find((v) => v.id === e.payload.resourceId)?.originId;
    if (originId) environmentId = originId;
  }
  const inEnv = visual.filter((r) => r.originId === environmentId);
  return { environmentId, desktopResourceId: inEnv.find((r) => r.type === "desktop")?.id ?? null, resourceIds: inEnv.map((r) => r.id) };
}

/** The resource the execution is using right now: the last `resource.in_use`, cleared by a later release of that resource. */
export function currentInUse(events: readonly ExecutionEvent[]): string | null {
  let current: string | null = null;
  for (const e of events) {
    if (e.type === "resource.in_use") current = e.payload.resourceId;
    else if ((e.type === "resource.released" || e.type === "resource.unavailable") && e.payload.resourceId === current) current = null;
    else if (e.type === "execution.state_changed" && ["completed", "failed", "cancelled", "interrupted"].includes(e.payload.to)) current = null;
  }
  return current;
}

export function inUseLabel(events: readonly ExecutionEvent[], resources: readonly ResourceSummary[]): string | null {
  const id = currentInUse(events);
  if (!id) return null;
  return resources.find((r) => r.id === id)?.name ?? "a resource";
}

export type InputActivity = Extract<ExecutionEvent, { type: "input.activity" }>;

/** Latest `input.activity` on the given resource, with its seq so the overlay can tell a new action from a re-render. */
export function latestInput(events: readonly ExecutionEvent[], resourceId: string | null): InputActivity | null {
  if (!resourceId) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e?.type === "input.activity" && e.payload.resourceId === resourceId) return e;
  }
  return null;
}

export interface OverlayMark {
  readonly kind: InputActivity["payload"]["kind"];
  /** Position as a percentage of the desktop; null for keyboard activity (no pointer). */
  readonly leftPct: number | null;
  readonly topPct: number | null;
  readonly label: string;
}

const clampPct = (n: number): number => Math.min(100, Math.max(0, n));

/** Maps a desktop-pixel action onto the stream view. Keyboard actions carry only a label (typed text is already masked). */
export function overlayMark(input: InputActivity, resolution: { width: number; height: number } | null): OverlayMark {
  const { kind, x, y, keys, textMasked } = input.payload;
  const hasPoint = x !== undefined && y !== undefined && resolution !== null;
  const label =
    kind === "type" ? `Typing${textMasked ? `: ${textMasked}` : ""}` : kind === "key" ? `Keys: ${(keys ?? []).join("+")}` : kind === "click" ? "Click" : kind === "drag" ? "Drag" : kind === "scroll" ? "Scroll" : "Move";
  return {
    kind,
    leftPct: hasPoint ? clampPct((x / resolution.width) * 100) : null,
    topPct: hasPoint ? clampPct((y / resolution.height) * 100) : null,
    label,
  };
}
