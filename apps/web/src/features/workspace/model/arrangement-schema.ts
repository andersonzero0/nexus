import { z } from "zod";

/**
 * Browser-local workspace state (contracts/workspace-storage.md). Every value read from storage is parsed with these schemas;
 * invalid ⇒ default, never thrown, never trusted (constitution Principle V). Stores geometry and the user's own annotation text only —
 * never server data.
 */
const Finite = z.number(); // Zod 4: NaN and ±Infinity are rejected by default
export const MAX_BLOCKS = 2000;
export const MAX_ANNOTATIONS = 500;
export const MAX_SELECTED = 200;

export const BLOCK_KEY_PATTERN = /^(agent|env|res):[0-9a-f-]{36}$/;
export const BlockKeySchema = z.string().regex(BLOCK_KEY_PATTERN);
export type BlockKey = z.infer<typeof BlockKeySchema>;

export const ANNOTATION_COLORS = ["paper", "sun", "mint", "sky", "rose", "ink"] as const;
const Color = z.enum(ANNOTATION_COLORS);
const Base = { id: z.uuid(), x: Finite, y: Finite, z: z.number().int(), color: Color };

export const AnnotationSchema = z.discriminatedUnion("kind", [
  z.object({ ...Base, kind: z.literal("note"), w: Finite.min(120), h: Finite.min(80), text: z.string().max(4000) }),
  z.object({ ...Base, kind: z.literal("text"), w: Finite.min(40), text: z.string().max(1000), size: z.enum(["s", "m", "l"]) }),
  z.object({ ...Base, kind: z.literal("rect"), w: Finite.min(40), h: Finite.min(40), style: z.enum(["solid", "dashed"]) }),
  z.object({ ...Base, kind: z.literal("arrow"), x2: Finite, y2: Finite, head: z.enum(["end", "both", "none"]) }),
  z.object({ ...Base, kind: z.literal("group"), w: Finite.min(200), h: Finite.min(140), label: z.string().max(80) }),
]);
export type Annotation = z.infer<typeof AnnotationSchema>;

export const PANEL_WIDTH = { min: 320, max: 1200, default: 480 } as const;
export const ZOOM = { min: 0.1, max: 2 } as const;

export const ArrangementSchema = z.object({
  version: z.literal(1),
  viewport: z.object({ x: Finite, y: Finite, zoom: Finite.min(ZOOM.min).max(ZOOM.max) }),
  blocks: z.record(BlockKeySchema, z.object({ x: Finite, y: Finite })).refine((b) => Object.keys(b).length <= MAX_BLOCKS, { message: `at most ${String(MAX_BLOCKS)} blocks` }),
  annotations: z.array(AnnotationSchema).max(MAX_ANNOTATIONS),
  annotationsHidden: z.boolean().default(false),
  panelWidth: Finite.min(PANEL_WIDTH.min).max(PANEL_WIDTH.max).default(PANEL_WIDTH.default),
  updatedAt: z.iso.datetime(),
});
export type Arrangement = z.infer<typeof ArrangementSchema>;

export const emptyArrangement = (now: Date = new Date()): Arrangement => ({
  version: 1,
  viewport: { x: 0, y: 0, zoom: 1 },
  blocks: {},
  annotations: [],
  annotationsHidden: false,
  panelWidth: PANEL_WIDTH.default,
  updatedAt: now.toISOString(),
});

/** Hook for older stored versions. None exist yet (version 1 is the first); returns `null` for anything unknown. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- hook signature for future stored versions
export function migrate(raw: unknown): unknown {
  return null;
}

export type ParseResult = { ok: true; value: Arrangement } | { ok: false; issues: readonly string[] };

export function parseArrangement(raw: unknown): ParseResult {
  const direct = ArrangementSchema.safeParse(raw);
  if (direct.success) return { ok: true, value: direct.data };
  const migrated = migrate(raw);
  if (migrated !== null) {
    const again = ArrangementSchema.safeParse(migrated);
    if (again.success) return { ok: true, value: again.data };
  }
  return { ok: false, issues: direct.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) };
}

export const serializeArrangement = (a: Arrangement): string => JSON.stringify(a);

// ---- sessionStorage "nexus.workspace.selection": keys only ------------------------------------------------------------
export const SelectionSchema = z.object({
  version: z.literal(1),
  selected: z.array(z.union([BlockKeySchema, z.uuid()])).max(MAX_SELECTED),
});
export type Selection = z.infer<typeof SelectionSchema>;
export const EMPTY_SELECTION: Selection = { version: 1, selected: [] };

/** Parses the stored selection; invalid ⇒ empty. Keys of entities that no longer exist are dropped. */
export function parseSelection(raw: unknown, exists: (key: string) => boolean = () => true): Selection {
  const parsed = SelectionSchema.safeParse(raw);
  if (!parsed.success) return EMPTY_SELECTION;
  return { version: 1, selected: parsed.data.selected.filter(exists) };
}
