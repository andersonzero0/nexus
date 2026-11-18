# Contract: Design Tokens and Theme

**Consumers**: every screen of `apps/web`; HeroUI v3 components (through variable mapping); the canvas.
**Source file**: `apps/web/src/shared/theme/tokens.css` (single source; FR-002). Feature code uses semantic
roles only — never primitives, never raw hex/oklch values (lint rule on `apps/web/src/features/**`).

## 1. Layers

1. **Primitives** `--nx-p-*`: neutral scale (warm, 0–1000), accent scale, status hues. Defined once.
2. **Semantic roles** `--nx-*`: what feature code uses. Redefined per theme.
3. **HeroUI mapping**: HeroUI v3 variables are assigned from roles, so every HeroUI component follows the
   identity. Exact HeroUI variable names MUST be re-verified against the HeroUI v3 theming docs/MCP during
   implementation; the list below is the intended mapping.

## 2. Semantic roles (required names)

| Group | Tokens | Purpose |
|---|---|---|
| Surfaces | `--nx-bg`, `--nx-surface-1`, `--nx-surface-2`, `--nx-surface-3`, `--nx-overlay` | page, panels, raised blocks, popovers, scrim |
| Ink | `--nx-ink-1` (primary text), `--nx-ink-2` (secondary), `--nx-ink-3` (tertiary/placeholder, non-text only unless ≥ 4.5:1) | text |
| Lines | `--nx-line`, `--nx-line-strong`, `--nx-focus` | hairlines, emphasized borders, focus ring |
| Accent | `--nx-accent`, `--nx-accent-ink` (text on accent), `--nx-accent-soft` | primary actions, selection, brand |
| Status | `--nx-status-{active,attention,danger,success,progress,paused,neutral}` + `-soft` + `-ink` each | status marks only (never decoration) |
| Canvas | `--nx-canvas-bg`, `--nx-canvas-dot`, `--nx-edge`, `--nx-edge-active`, `--nx-edge-unavailable`, `--nx-block-shadow`, `--nx-annotation-{paper,sun,mint,sky,rose,ink}` | canvas surface, connections, annotations |
| Type | `--nx-font-display`, `--nx-font-ui`, `--nx-font-mono`, `--nx-font-wordmark`; sizes `--nx-text-{xs,sm,md,lg,xl,2xl,3xl}`; `--nx-leading-{tight,normal}`; `--nx-tracking-{tight,normal,wide}` | typography (R2) |
| Space | `--nx-space-{0_5,1,1_5,2,3,4,5,6,8,10,12,16}` (4 px base) | spacing |
| Radius | `--nx-radius-{xs,sm,md,lg,xl,full}` | corners (blocks `lg`, controls `md`, chips `full`) |
| Shadow | `--nx-shadow-{1,2,3}` | elevation (hairline-first; shadows subtle) |
| Motion | `--nx-duration-{instant,fast,normal,slow}`, `--nx-ease-{standard,emphasized,exit}` | all transitions; reduced motion forces `instant` |
| Icon | `--nx-icon-stroke` (1.75), `--nx-icon-{sm,md,lg}` (14/16/20 px) | Lucide sizing |
| Layout | `--nx-nav-width`, `--nx-content-max`, `--nx-z-{canvas,annotation,edge,block,panel,popover,toast,announcer}` | layout and stacking |

Existing tokens (`--nx-text-*`, `--nx-space-*`, `--nx-radius-*`, `--nx-shadow-*`, `--nx-state-*`,
`--nx-duration-*`, `--nx-ease`) are migrated to the names above in the same change; aliases are kept for one
release so untouched code keeps compiling and looking right.

## 3. HeroUI v3 mapping (verified 2026-11-17, T005)

Names verified against the installed `@heroui/styles` 3.2.7 (`dist/themes/default/variables.css`, `dist/themes/shared/theme.css`).
`tokens.css` is unlayered, so it wins over HeroUI's `@layer base` declarations without raising specificity.

| HeroUI variable | ← NEXUS role |
|---|---|
| `--background` | `--nx-bg` |
| `--foreground` | `--nx-ink-1` |
| `--surface`, `--surface-secondary`, `--surface-tertiary` (+ `-foreground`) | `--nx-surface-1`, `-2`, `-3` (`--nx-ink-1`) |
| `--overlay` (+ `--overlay-foreground`) | `--nx-surface-1` (`--nx-ink-1`) |
| `--muted`, `--field-placeholder` | `--nx-ink-2` |
| `--default` (+ `-foreground`) | `--nx-surface-3` (`--nx-ink-1`) |
| `--field-background`, `--field-foreground`, `--segment`, `--segment-foreground` | `--nx-surface-1`, `--nx-ink-1` |
| `--border`, `--separator` | `--nx-line` |
| `--focus` | `--nx-focus` |
| `--link` | `--nx-accent` |
| `--backdrop` | `--nx-overlay` |
| `--accent` / `--accent-foreground` | `--nx-accent` / `--nx-accent-ink` |
| `--success` / `--warning` / `--danger` | `--nx-status-active` / `-attention` / `-danger` |
| `--success-foreground` / `--warning-foreground` / `--danger-foreground` | `--nx-surface-1` (dark: `--nx-bg`) / `--nx-ink-1` / `--nx-surface-1` (dark: `--nx-bg`) |
| `--radius` (HeroUI derives `--radius-xs..4xl` and `--field-radius` from it) | `--nx-radius-md` |

HeroUI derives hover and soft variants (`--accent-hover`, `--accent-soft`, `--danger-soft-foreground`, …) with
`color-mix` from the variables above, so no other variable is assigned. HeroUI has no font-family variable: the UI face is
applied on `body` through `--nx-font-ui` (Tailwind `font-sans` is not used by NEXUS code).

## 4. Required contrast pairs (WCAG 2 AA; FR-028, SC-005)

Asserted by a unit test that computes contrast from the token values for **both themes**:

| Foreground | Background | Minimum |
|---|---|---|
| `ink-1`, `ink-2` | `bg`, `surface-1`, `surface-2`, `surface-3`, `canvas-bg` | 4.5:1 |
| `accent-ink` | `accent` | 4.5:1 |
| `status-*-ink` | `status-*-soft` | 4.5:1 |
| `status-*` (icon/border) | `surface-1`, `surface-2` | 3:1 |
| `focus` | every surface it can appear on | 3:1 |
| `edge`, `edge-active` | `canvas-bg` | 3:1 |
| `line-strong` (control borders) | adjacent surface | 3:1 |
| annotation text `ink-1` | each `annotation-*` fill | 4.5:1 |

Forced colors (`@media (forced-colors: active)`): blocks, edges and focus use system colors
(`CanvasText`, `Highlight`, `LinkText`); status marks keep their icons and labels; no meaning is lost.

## 5. Theme behavior (FR-003)

- Preference `system | light | dark` stored in `localStorage["nexus.theme"]` (existing module).
- `system` follows `prefers-color-scheme` live.
- Applied as `.dark`/`.light` class + `data-theme` on `<html>` before first paint (inline boot script in
  `index.html` reads the preference) — no flash of the wrong theme.
- Theme switch control lives in the app shell (icon button with accessible name "Theme: <current>") and in
  Settings → Appearance.

## 6. Typography usage

| Element | Face | Size / weight |
|---|---|---|
| Wordmark | `--nx-font-wordmark` (Geist Pixel) | fixed SVG-like size, never body text |
| Page title | display | `3xl` / 600, tracking tight |
| Section title, block title | display | `lg`–`xl` / 600 |
| Body, labels, controls | ui | `sm`–`md` / 400–500 |
| Ids, keys, logs, kbd hints, masked params | mono | `xs`–`sm` / 400 |

## 7. Motion

| Use | Duration | Easing |
|---|---|---|
| Hover/press feedback | `fast` (120 ms) | standard |
| Panel/popover in | `normal` (180 ms) | emphasized |
| Exit | `fast` | exit |
| Edge activity pulse | 1.6 s loop | linear — **off** under reduced motion (static "active" style instead) |
| Celebration | ≤ 2.5 s total | — off under reduced motion |

`prefers-reduced-motion: reduce` ⇒ all durations `instant`, no loops, Piixpal sprites `still`, sticker `peel`
off (FR-029, SC-009).
