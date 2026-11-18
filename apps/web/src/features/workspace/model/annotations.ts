import { ANNOTATION_COLORS, MAX_ANNOTATIONS, type Annotation } from "./arrangement-schema";

export type AnnotationKind = Annotation["kind"];
export const ANNOTATION_KINDS: readonly AnnotationKind[] = ["note", "text", "arrow", "rect", "group"];
export const isAnnotationKind = (k: string): k is AnnotationKind => (ANNOTATION_KINDS as readonly string[]).includes(k);

/** Minimum sizes from the stored schema (contracts/workspace-storage.md). */
export const ANNOTATION_MIN = { note: { w: 120, h: 80 }, text: { w: 40, h: 24 }, rect: { w: 40, h: 40 }, group: { w: 200, h: 140 } } as const;
export const ARROW_PAD = 12;

export const COLOR_LABEL: Record<(typeof ANNOTATION_COLORS)[number], string> = { paper: "Paper", sun: "Sun", mint: "Mint", sky: "Sky", rose: "Rose", ink: "Ink" };

const nextZ = (list: readonly Annotation[]): number => list.reduce((m, a) => Math.max(m, a.z), 0) + 1;

/** A new annotation at a point (flow coordinates). Groups sit below the rest so they never hide a note drawn inside them. */
export function createAnnotation(kind: AnnotationKind, at: { x: number; y: number }, existing: readonly Annotation[], id: string = crypto.randomUUID()): Annotation | null {
  if (existing.length >= MAX_ANNOTATIONS) return null;
  const base = { id, x: Math.round(at.x), y: Math.round(at.y), z: kind === "group" ? 0 : nextZ(existing) };
  switch (kind) {
    case "note": return { ...base, kind, color: "sun", w: 200, h: 140, text: "" };
    case "text": return { ...base, kind, color: "ink", w: 160, text: "Text", size: "m" };
    case "rect": return { ...base, kind, color: "sky", w: 200, h: 120, style: "solid" };
    case "arrow": return { ...base, kind, color: "ink", x2: base.x + 160, y2: base.y, head: "end" };
    case "group": return { ...base, kind, color: "paper", w: 360, h: 240, label: "Group" };
  }
}

export const updateAnnotation = (list: readonly Annotation[], id: string, patch: Partial<Annotation>): Annotation[] => list.map((a) => (a.id === id ? ({ ...a, ...patch } as Annotation) : a));

/** Removing an annotation changes nothing else: blocks, lines, grants and approvals are not touched. */
export const removeAnnotation = (list: readonly Annotation[], id: string): Annotation[] => list.filter((a) => a.id !== id);

/** Box of an annotation in flow coordinates (an arrow's box spans both ends, padded so the head is not clipped). */
export function annotationBox(a: Annotation): { x: number; y: number; w: number; h: number } {
  switch (a.kind) {
    case "arrow": {
      const x = Math.min(a.x, a.x2) - ARROW_PAD;
      const y = Math.min(a.y, a.y2) - ARROW_PAD;
      return { x, y, w: Math.abs(a.x2 - a.x) + ARROW_PAD * 2, h: Math.abs(a.y2 - a.y) + ARROW_PAD * 2 };
    }
    case "note": return { x: a.x, y: a.y, w: a.w, h: a.h };
    case "rect": return { x: a.x, y: a.y, w: a.w, h: a.h };
    case "group": return { x: a.x, y: a.y, w: a.w, h: a.h };
    case "text": return { x: a.x, y: a.y, w: a.w, h: a.size === "l" ? 48 : a.size === "m" ? 32 : 24 };
  }
}

/** Moves an annotation by a delta; an arrow moves both its ends. */
export function moveAnnotation(a: Annotation, dx: number, dy: number): Annotation {
  const moved = { ...a, x: Math.round(a.x + dx), y: Math.round(a.y + dy) };
  return a.kind === "arrow" ? ({ ...moved, x2: Math.round(a.x2 + dx), y2: Math.round(a.y2 + dy) } as Annotation) : (moved);
}

const KIND_NAME: Record<AnnotationKind, string> = { note: "Note", text: "Text", arrow: "Arrow", rect: "Rectangle", group: "Group" };
export const kindName = (k: AnnotationKind): string => KIND_NAME[k];

/** Accessible name: the kind plus the person's own text, so a screen reader hears what the note says. */
export function annotationLabel(a: Annotation): string {
  const text = a.kind === "note" || a.kind === "text" ? a.text : a.kind === "group" ? a.label : "";
  const trimmed = text.trim().replace(/\s+/g, " ");
  return trimmed ? `${KIND_NAME[a.kind]}: ${trimmed.slice(0, 120)}` : `${KIND_NAME[a.kind]} (empty)`;
}
