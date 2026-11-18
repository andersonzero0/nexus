/**
 * Group membership (FR-038). A group "contains" whatever lies fully inside its box when a drag of the group STARTS; those items move
 * with it. Membership is never stored: dragging a block out of the box simply means it is not inside at the next group drag, and deleting
 * a group leaves everything where it is.
 */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
export interface Item extends Rect {
  readonly id: string;
}

export const fullyInside = (inner: Rect, outer: Rect): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

/** Ids of the items fully inside the group's box (the group itself and other groups' own membership are not considered). */
export function containedIds(group: Item, items: readonly Item[]): string[] {
  return items.filter((i) => i.id !== group.id && fullyInside(i, group)).map((i) => i.id);
}

export interface GroupDrag {
  readonly groupId: string;
  readonly origin: { readonly x: number; readonly y: number };
  readonly members: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
}

/** Captured at drag start: who is inside and where everything was. */
export function startGroupDrag(group: Item, items: readonly Item[]): GroupDrag {
  const ids = new Set(containedIds(group, items));
  return { groupId: group.id, origin: { x: group.x, y: group.y }, members: new Map(items.filter((i) => ids.has(i.id)).map((i) => [i.id, { x: i.x, y: i.y }])) };
}

/** New positions of every member when the group is now at `to`. */
export function memberPositions(drag: GroupDrag, to: { x: number; y: number }): Map<string, { x: number; y: number }> {
  const dx = to.x - drag.origin.x;
  const dy = to.y - drag.origin.y;
  return new Map([...drag.members].map(([id, p]) => [id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) }]));
}
