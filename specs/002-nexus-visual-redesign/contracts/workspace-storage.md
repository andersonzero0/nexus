# Contract: Workspace Arrangement Storage (browser-local)

**Boundary**: persisted JSON (constitution V) — **every** key below is validated with Zod on every read; an
invalid or unreadable value is discarded and replaced by its default (never thrown, never trusted).
**Owner modules**: `apps/web/src/features/workspace/model/arrangement-store.ts` (+ `arrangement-schema.ts`) for
`nexus.workspace.v1` and `nexus.workspace.selection`; `apps/web/src/shared/personality/provider.tsx` for
`nexus.personality`; `apps/web/src/shared/theme/index.ts` for `nexus.theme`.
**Entities**: see [data-model.md §1](../data-model.md).

## Keys

| Key | Storage | Value | Written when |
|---|---|---|---|
| `nexus.workspace.v1` | `localStorage` | `WorkspaceArrangement` JSON | block moved, viewport changed (debounced 300 ms), annotation changed, tidy-up, reconcile prune; flushed on `pagehide` |
| `nexus.workspace.selection` | `sessionStorage` | `WorkspaceSelection` JSON | selection changes on the canvas; read when returning from a page outside the canvas (FR-024, US10-AS6) |
| `nexus.personality` | `localStorage` | `{ "enabled": boolean }` | Settings toggle |
| `nexus.theme` | `localStorage` | `"system" \| "light" \| "dark"` | existing (validated by the existing literal check in `shared/theme/index.ts`) |

## Schema (normative shape; implemented in Zod)

```ts
const Finite = z.number().finite();
const BlockKey = z.string().regex(/^(agent|env|res):[0-9a-f-]{36}$/);
const Color = z.enum(["paper", "sun", "mint", "sky", "rose", "ink"]);
const Base = { id: z.uuid(), x: Finite, y: Finite, z: z.number().int(), color: Color };

const Annotation = z.discriminatedUnion("kind", [
  z.object({ ...Base, kind: z.literal("note"), w: Finite.min(120), h: Finite.min(80), text: z.string().max(4000) }),
  z.object({ ...Base, kind: z.literal("text"), w: Finite.min(40), text: z.string().max(1000), size: z.enum(["s", "m", "l"]) }),
  z.object({ ...Base, kind: z.literal("rect"), w: Finite.min(40), h: Finite.min(40), style: z.enum(["solid", "dashed"]) }),
  z.object({ ...Base, kind: z.literal("arrow"), x2: Finite, y2: Finite, head: z.enum(["end", "both", "none"]) }),
  z.object({ ...Base, kind: z.literal("group"), w: Finite.min(200), h: Finite.min(140), label: z.string().max(80) }),
]);

export const ArrangementSchema = z.object({
  version: z.literal(1),
  viewport: z.object({ x: Finite, y: Finite, zoom: Finite.min(0.1).max(2) }),
  blocks: z.record(BlockKey, z.object({ x: Finite, y: Finite })),   // ≤ 2000 entries (refine)
  annotations: z.array(Annotation).max(500),
  annotationsHidden: z.boolean().default(false),
  panelWidth: Finite.min(320).max(1200).default(480),   // side panel (machine, agent, resource, models)
  updatedAt: z.iso.datetime(),
});

// sessionStorage "nexus.workspace.selection" — only keys, never server data; default { selected: [] }
export const SelectionSchema = z.object({
  version: z.literal(1),
  selected: z.array(z.union([BlockKey, z.uuid()])).max(200),   // block keys or annotation ids
});

// localStorage "nexus.personality" — default { enabled: true }
export const PersonalitySchema = z.object({ enabled: z.boolean() });
```

## Read algorithm

1. `localStorage.getItem` inside `try` (storage may throw) → `null` ⇒ empty arrangement ⇒ auto layout.
2. `JSON.parse` failure or schema failure ⇒ try `migrate(raw)` for a known older `version`; otherwise discard,
   `console.warn("workspace arrangement discarded", issues)`, auto layout. Never a blank canvas (SC-010).
3. Valid ⇒ apply viewport and positions; blocks without a position ⇒ free-slot placement.

## Write algorithm

- Debounced 300 ms; `pagehide` flushes synchronously.
- Write failure (quota/private mode) ⇒ keep in memory, show once: "Layout won't be remembered in this browser".
- Writes include `updatedAt`. On a `storage` event for this key from another tab: if not mid-drag/mid-edit and
  incoming `updatedAt` is newer, apply it; otherwise ignore (the next local write wins).

## Invariants (unit tested)

- Round-trip: `parse(serialize(a))` deep-equals `a` for any valid `a` (property test).
- Reload restores identical positions, viewport and annotations (SC-010, SC-012).
- Pruning removes only `blocks` entries whose entity was absent in **two consecutive successful** fetches;
  annotations are never pruned.
- No server data (names, statuses, grants) is ever written to storage — only ids, geometry and the user's
  own annotation text.
- `nexus.workspace.selection` and `nexus.personality`: invalid JSON or schema failure ⇒ default value
  (`{ version: 1, selected: [] }`, `{ enabled: true }`); selected keys whose entity no longer exists are dropped.
