# Contract: Personality Elements (Piixpal creatures, Stick It Up stickers)

**Module**: `apps/web/src/shared/personality/` — the only place that imports `piixpal*` or `stick-it-up`
(lint rule + dependency-cruiser rule). Feature code renders slots, never library components.

## Slots (the only allowed placements; FR-030, FR-031)

| Slot component | Where | Content | Behavior |
|---|---|---|---|
| `<EmptyCompanion variant>` | empty states of list pages and the empty canvas | one Piixpal sprite **or** one sticker + one friendly line (text lives outside the slot, so it remains when personality is off) | contained box, `still` under reduced motion |
| `<FirstRunGuide>` art | first-run guide on the empty canvas | one sprite (may react to hover/poke) | never overlaps the guide's buttons |
| `<WaitCompanion>` | waits > 600 ms in non-operational areas, shown in the waiting state **after** a form is submitted and outside its fields (e.g. "Creating your machine…" after "Create and start") | small sprite | removed when the wait ends |
| `celebrate(kind)` | success moments: environment started, task completed, access granted, first agent created | sticker pop near the triggering control, outside operational content | auto-dismiss ≤ 2.5 s, `pointer-events: none`, `aria-hidden` |

**Forbidden** (enforced by not offering slots there + E2E check): live monitor, execution timeline, approvals
page content, approval pins/cards, canvas blocks/edges/panels, form fields and their labels/errors (in dialogs
or pages), tables/lists with data. A dialog may show a `WaitCompanion` only in its post-submit waiting state.

## Rules

- All personality DOM is `aria-hidden="true"` and `pointer-events: none` except the poke target of a sprite,
  which is a decorative element outside the tab order (no keyboard trap, no information).
- Effective enablement = user toggle (`nexus.personality.enabled`, default on) ∧ not `forced-colors: active`.
- Off ⇒ slots render `null`, reserve **no** space, and layouts are identical to "no asset" (FR-032).
- `prefers-reduced-motion: reduce` ⇒ sprites `still`, no `peel`, celebrations appear/disappear without motion
  (or are skipped).
- Asset/script load failure ⇒ slot renders `null` (no hole, no error UI).
- Loading: personality code lives in its own lazy chunk, fetched only when enabled and a slot mounts; no CDN,
  no network beyond the app's own origin.
- Allowlist: stickers and sprites used are enumerated in `shared/personality/catalog.ts`; a build test fails
  if the bundle contains sticker components outside the allowlist or the personality chunk exceeds 150 KB gzip.
- Licenses: `piixpal` (MIT), `stick-it-up` (MIT) recorded in `docs/frontend-integrations.md` with version,
  official source and purpose (FR-033). No stickers referencing third-party IP.

## Settings

Settings → Appearance: switch "Characters and stickers" (on/off) with description "Small pixel friends on
empty pages and celebrations. They never cover your work." Change takes effect immediately on all screens.
