# UI Simplification, Phase 1 (Foundation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give NEXUS its new GNOME-style shell (split sidebar with header bar, four places plus Home and Inbox, global search) and Adwaita-flavoured tokens, while every existing page and the canvas at `/` keep working.

**Architecture:** Frontend only (`apps/web`). Tokens change in `shared/theme`; new small primitives in `shared/ui`; a pure `sections.ts` maps every existing route to one of the new places; `AppLayout` is rebuilt on top of them; old pages are grouped under their place by a `SectionTabs` header instead of being removed.

**Tech Stack:** React 19, Vite 7, Tailwind 4, HeroUI v3, TanStack Router, lucide (through `shared/ui/icons.ts` only), vitest + Testing Library (jsdom), Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-08-ui-simplification-design.md` and `DESIGN.md`. Read both first.

## Global Constraints

- No backend, API or contract change in this phase.
- The canvas stays at `/` with its `?open=` / `?conversation=` search params untouched (phase 2 moves it).
- Colours only through `--nx-*` roles in `tokens.css`; every new role used as text or surface is added to `apps/web/tests/theme/contrast.test.ts` (AA: text 4.5:1, non-text 3:1) for light and dark.
- Fonts self-hosted through Fontsource, latin subset only; total woff2 budget 250 KB (spec 002 R2).
- Icons only through `src/shared/ui/icons.ts` (ESLint rule).
- UI copy: sentence case, no "please", no "successfully", verb-first buttons.
- Motion only with `--nx-duration-*`/`--nx-ease-*`, and nothing moves under `prefers-reduced-motion: reduce`.
- The landmark `navigation` named "Main" must stay unique (e2e contract).
- Keyboard: everything reachable; visible focus; the drawer traps focus while open and returns it on close.

## Review Focus

1. Pending approvals arriving while the person is on any page: the Inbox count updates live (today's `usePendingCount` + `useApprovalsLive` subscription must survive the layout rewrite exactly once). Pinned in Task 4.
2. Deep links to grouped pages (`/resources`, `/host`, `/audit`, `/providers`, `/executions/$id`): the right sidebar place is marked current and the right tab is selected. Pinned in Task 3.
3. Narrow screens (375 px): sidebar becomes a drawer; no horizontal scroll; Escape closes it and focus returns to the menu button. Pinned in Task 4.
4. Long agent or page names in the palette and tabs truncate without breaking layout; full name stays the accessible name. Pinned in Task 2.
5. Signed-out state: the sidebar must never render before auth resolves. `AuthGate` wraps the whole router in `main.tsx`; Task 4 must not touch `main.tsx` or `auth-gate.tsx` (checked in its step 4).

---

### Task 1: Adwaita tokens and Inter font

**Files:**
- Modify: `apps/web/package.json` (add `@fontsource-variable/inter` `5.3.0` or the newest 5.x, pinned exactly)
- Modify: `apps/web/src/shared/theme/fonts.css` (add Inter face; `--nx-font-ui` starts with `"Inter Variable"`; `--nx-font-wordmark` becomes `var(--nx-font-display)`)
- Modify: `apps/web/src/shared/theme/tokens.css` (new tokens below)
- Test: `apps/web/tests/theme/contrast.test.ts`, new `apps/web/tests/theme/adwaita-tokens.test.ts`

**Interfaces:**
- Produces CSS custom properties: `--nx-headerbar-height: 2.75rem`, `--nx-content-max: 40rem`, `--nx-sidebar-bg: var(--nx-surface-2)`, `--nx-row-hover` (light: `var(--nx-surface-3)`, dark: its dark counterpart), `--nx-row-selected: var(--nx-accent-soft)`, `--nx-radius-window: var(--nx-radius-lg)`, `--nx-radius-pill: var(--nx-radius-full)`. `--nx-nav-width` stays `15rem`.

- [ ] **Step 1: Write the failing tests.** In `adwaita-tokens.test.ts` (uses `rawValue` from `./css-tokens`): for both themes, each new token above resolves to a non-empty value; `--nx-headerbar-height` is `2.75rem`; `--nx-content-max` is `40rem`. Read `fonts.css` as text and assert `--nx-font-ui` begins with `"Inter Variable"` and `--nx-font-wordmark` is `var(--nx-font-display)`. In `contrast.test.ts` add `--nx-sidebar-bg`, `--nx-row-hover` and `--nx-row-selected` to the `ink-1`/`ink-2` ≥ 4.5:1 and focus ≥ 3:1 checks.
- [ ] **Step 2: Run** `pnpm --filter @nexus/web test -- tests/theme` → FAIL (tokens undefined).
- [ ] **Step 3: Implement.** Install the font, add the `@font-face` with the same latin `unicode-range` as the other faces, add the tokens to the roles layer (light block and dark block), update the fonts header comment (ui = Inter, wordmark = display).
- [ ] **Step 4: Run** the theme tests → PASS. Run `pnpm --filter @nexus/web build` → passes, including `check-personality-bundle`; check the built woff2 total stays ≤ 250 KB (`du -cb apps/web/dist/assets/*.woff2`).
- [ ] **Step 5: Commit** `feat(web): Adwaita-flavoured layout tokens and Inter as the UI font`.

### Task 2: Shell primitives (HeaderBar, BoxedList, SectionTabs) and toast restyle

**Files:**
- Create: `apps/web/src/shared/ui/header-bar.tsx`, `apps/web/src/shared/ui/boxed-list.tsx`, `apps/web/src/shared/ui/section-tabs.tsx`
- Modify: `apps/web/src/shared/ui/toast.tsx` (visual only: bottom-centre pill, `--nx-radius-pill`, inverse colours from tokens; API unchanged)
- Test: `apps/web/tests/shell/primitives.test.tsx`

**Interfaces:**
- Produces:
  - `HeaderBar({ title?: ReactNode; start?: ReactNode; end?: ReactNode; className?: string }): JSX.Element` — a `header` element, height `--nx-headerbar-height`, three slots, title centred and truncated.
  - `BoxedList({ label?: string; children: ReactNode }): JSX.Element` — `role="list"`, optional visible group label (`h2`, 0.875 rem, 500) above a rounded box (`--nx-radius-window`, hairline `--nx-line`).
  - `BoxedRow({ icon?: ReactNode; title: string; subtitle?: ReactNode; end?: ReactNode; to?: string; onPress?: () => void }): JSX.Element` — `role="listitem"`; renders a router `Link` when `to` is set, a `button` when `onPress` is set, plain otherwise; title truncates with the full title as accessible name.
  - `SectionTabs({ label: string; tabs: ReadonlyArray<{ to: string; label: string }> }): JSX.Element` — a `nav` with `aria-label={label}` (never "Main"), links with `aria-current="page"` on the active one (exact match, or prefix match for `/executions/…`).

- [ ] **Step 1: Write the failing tests** (`primitives.test.tsx`, jsdom, render inside a memory router as the existing component tests do):
  - `HeaderBar` renders a `banner`-less `header` containing title, start and end slots in that order.
  - `BoxedList label="Needs you"` exposes a list with that visible heading; two `BoxedRow`s are two listitems.
  - `BoxedRow` with a 120-character title has that full title as its accessible name and the class that truncates (`truncate`).
  - `BoxedRow to="/agents"` is a link; `onPress` variant is a button that calls the handler once on click.
  - `SectionTabs label="Machines sections"` at path `/resources` marks "Resources" `aria-current="page"` and no other; at `/executions/abc` marks "Executions".
- [ ] **Step 2: Run** `pnpm --filter @nexus/web test -- tests/shell` → FAIL (modules missing).
- [ ] **Step 3: Implement** the three components with Tailwind classes on `--nx-*` tokens; restyle the toast container only.
- [ ] **Step 4: Run** the shell tests and the existing toast users' tests (`pnpm --filter @nexus/web test`) → PASS.
- [ ] **Step 5: Commit** `feat(web): header bar, boxed list and section tabs primitives`.

### Task 3: Route-to-place map

**Files:**
- Create: `apps/web/src/app/sections.ts`
- Test: `apps/web/tests/shell/sections.test.ts`

**Interfaces:**
- Produces:
  - `type PlaceId = "home" | "inbox" | "agents" | "machines" | "activity" | "settings"`
  - `PLACES: ReadonlyArray<{ id: PlaceId; label: string; to: string; tabs?: ReadonlyArray<{ to: string; label: string }> }>` with exactly:
    - home → `/`, label "Home"
    - inbox → `/approvals`, label "Inbox"
    - agents → `/agents`, label "Agents"
    - machines → `/environments`, label "Machines", tabs: Environments `/environments`, Resources `/resources`, Host access `/host`, Integrations `/integrations`
    - activity → `/executions`, label "Activity", tabs: Executions `/executions`, Audit `/audit`
    - settings → `/settings`, label "Settings", tabs: Settings `/settings`, Providers `/providers`
  - `placeOf(pathname: string): PlaceId` — exact or prefix match on the place and its tabs (`/executions/x` → activity); unknown paths → `"home"`.

  Tab labels keep today's link names on purpose: the e2e suite clicks them by name.

- [ ] **Step 1: Write the failing test**: a table test of `placeOf` for `/`, `/approvals`, `/agents`, `/environments`, `/resources`, `/host`, `/integrations`, `/executions`, `/executions/0193-abc`, `/audit`, `/settings`, `/providers`, `/nope` with the expected place; and `PLACES.map(p => p.label)` equals `["Home","Inbox","Agents","Machines","Activity","Settings"]`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `sections.ts`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(web): map every route to one of the six places`.

### Task 4: New AppLayout with split sidebar, drawer and global search

**Files:**
- Modify: `apps/web/src/app/layout.tsx` (rewrite)
- Create: `apps/web/src/app/global-search.tsx`
- Modify: `apps/web/src/app/router.tsx` (wrap grouped pages with their `SectionTabs`, see step 3)
- Test: `apps/web/tests/shell/layout.test.tsx`

**Interfaces:**
- Consumes: `HeaderBar`, `SectionTabs` (Task 2); `PLACES`, `placeOf` (Task 3); `usePendingCount`, `useApprovalsLive` (`features/approvals/api`); `useAgents` (`features/agents/api`); `CommandPalette`, `PaletteItem` (`shared/ui/command-palette`); `ConnectionBadge`, `ThemeSwitch`, `SignOut` (keep, move into the sidebar footer).
- Produces: `GlobalSearch({ open: boolean; onClose: () => void }): JSX.Element` — palette items: every place and every tab (group "Go to"), every agent (group "Agents", hint = status, selecting navigates to `/agents`; the agents page has no per-agent search param yet, phase 4 adds the agent page).

Layout (≥ 768 px): sidebar `--nx-nav-width` on `--nx-sidebar-bg` with its own `HeaderBar` (start: Search button, aria-label "Search", opens `GlobalSearch`; title: wordmark "nexus" in `--nx-font-wordmark`; end: nothing yet — New chat arrives in phase 2). Below: Home, Inbox (badge `data-testid="pending-badge"`, aria-label "`N` waiting for you", as today), a gap, then Agents, Machines, Activity, Settings. Footer: connection, theme, sign out. `nav aria-label="Main"` wraps the place links. `Cmd/Ctrl+K` opens search anywhere. Main area: `<main id="main">` with the `Outlet`. Skip link kept.
Layout (< 768 px): a top `HeaderBar` with a menu button (aria-label "Open navigation") that opens the same sidebar as a drawer (dialog semantics, focus trapped, Escape and backdrop close, focus returns to the button); search button on the right.

- [ ] **Step 1: Write the failing tests** (`layout.test.tsx`, jsdom, providers mocked the way existing layout-adjacent tests mock `useApi`/`useWs`; set `window.innerWidth` and dispatch `resize` or mock `matchMedia` for the two widths):
  - The `navigation` "Main" has exactly six links with names Home, Inbox, Agents, Machines, Activity, Settings, in that order.
  - At `/resources` the "Machines" link has `aria-current="page"`.
  - With `usePendingCount` returning 3, the Inbox link contains `pending-badge` with text "3" and label "3 waiting for you"; with 0 there is no badge.
  - `useApprovalsLive` is called once per layout mount.
  - Pressing `Control+K` opens a dialog named "Search NEXUS"; typing "mach" shows "Machines"; Enter navigates to `/environments`.
  - Narrow width: the sidebar links are not in the document until "Open navigation" is pressed; Escape closes the drawer and focus is back on that button.
- [ ] **Step 2: Run** `pnpm --filter @nexus/web test -- tests/shell/layout` → FAIL.
- [ ] **Step 3: Implement** the layout and `GlobalSearch`. In `router.tsx`, wrap the components of grouped routes (environments, resources, host, integrations, executions, execution detail, audit, settings, providers) in a small `withSection(placeId, Page)` helper that renders `<SectionTabs label={`${place.label} sections`} tabs={place.tabs} />` above the page. The index route (canvas) and `/agents`, `/approvals` are not wrapped.
- [ ] **Step 4: Run** `git diff --quiet apps/web/src/main.tsx apps/web/src/app/auth-gate.tsx` (must exit 0), the layout tests, then the full web suite `pnpm --filter @nexus/web test`, `typecheck` and `lint` → all PASS (fix tests that asserted the old 11-link nav by asserting the new contract, not by restoring old links).
- [ ] **Step 5: Commit** `feat(web): GNOME-style split sidebar with six places, drawer and global search`.

### Task 5: E2E contract update

**Files:**
- Modify: `tests/e2e/**/*.spec.ts` that rely on the old nav (found by `grep -rn 'getByRole("link", { name: "Approvals" }\|navigation", { name: "Main" })' tests/e2e`)
- Modify: `tests/e2e/a11y-all-views.spec.ts` and `tests/e2e/redesign/a11y-sweep.spec.ts` if they list nav entries

- [ ] **Step 1: Update selectors only where a name or place changed.** "Approvals" nav link → "Inbox". Links scoped to `navigation "Main"` for Environments, Resources, Host access, Integrations, Executions, Audit, Providers → the place link first ("Machines", "Activity", "Settings"), then the tab link by its unchanged name inside `navigation "<Place> sections"`. Unscoped `getByRole("link", { name: "Resources" })` keeps working through the tabs only when the page is already in that place: prepend a click on the place link where needed. No assertion about behaviour changes.
- [ ] **Step 2: Run** with the local stack up: `pnpm test:e2e` and `pnpm test:e2e:redesign` → PASS. If a spec fails for a reason unrelated to navigation, stop and report it with the failure output instead of changing it.
- [ ] **Step 3: Commit** `test(e2e): follow the six-place navigation`.

### Task 6: ADR and phase-1 finish gate

**Files:**
- Create: `docs/adr/0011-conversation-first-gnome-shell.md` (status Accepted 2026-12-08; supersedes the canvas-as-home and canvas-as-only-grant-surface parts of ADR-0008; records: conversation-first home, six places, GNOME/Adwaita look built in-house on HeroUI, Inter UI font, canvas removal schedule (`/map` in phase 2, deleted in phase 7), the two read-only endpoints, Tauri as the later desktop shell)
- Modify: `docs/adr/0008-canvas-workspace-and-identity.md` (status line: "Partly superseded by ADR-0011")
- Create: `tests/e2e/redesign/shell-screens.spec.ts` (screenshots only, not a regression gate)

- [ ] **Step 1: Write the ADR** in the format of ADR-0008 (Status, Source, Decision, Alternatives rejected) and update the 0008 status line.
- [ ] **Step 2: Add the screenshot spec**: signed in, for widths 375 and 1280, themes light and dark (set the stored theme preference before load), visit `/agents`, `/environments`, `/resources`, `/executions`, `/settings`, and at 375 also the open drawer; save to `test-results/shell/<page>-<width>-<theme>.png`; assert no horizontal scroll (`document.documentElement.scrollWidth <= innerWidth`) and no console errors.
- [ ] **Step 3: Run** the screenshot spec, open every PNG and look at it; walk the `DESIGN.md` §9 checklist for the shell (focus visible, contrast test green, reduced motion: drawer opens instantly, personality off: no mascots in the shell). Record pass/fail per item in the PR description draft (`docs/superpowers/plans/2026-12-08-ui-phase-1-foundation.md` bottom, "Gate result").
- [ ] **Step 4: Run** `pnpm --filter @nexus/web typecheck && pnpm --filter @nexus/web lint && pnpm --filter @nexus/web test && pnpm --filter @nexus/web build` → all PASS.
- [ ] **Step 5: Commit** `docs(adr-0011): conversation-first GNOME shell; phase 1 gate`.

## Gate result

Phase 1 (foundation), 2026-12-10. DESIGN.md §9 walked for the shell:

- [x] `pnpm --filter @nexus/web typecheck` clean; build OK (fonts 138.8 KB of 250, personality chunks 98.8 KB of 150); unit tests 604/604.
- [~] Lint: 2 errors, both pre-existing and in files this branch does not touch (`tests/conversations/tool-entry-captures.test.tsx:20`, `tests/providers/model-vision.test.tsx:43`). Nothing new.
- [x] Screenshots at 375 and 1280 px, light and dark, for /agents /environments /resources /executions /settings plus the open drawer at 375 (22 PNGs, `test-results/shell/`): looked at; six places, current place highlighted, section tabs scroll sideways at 375.
- [x] No horizontal scroll at 375 px and no console errors: asserted by `shell-screens.spec.ts` (passes in 4 combinations).
- [x] Focus visible and nothing traps keyboard focus: `a11y-all-views` keyboard test passes; axe passes at 1366/1920/2560 px in both themes.
- [x] Contrast test green (new surfaces `--nx-sidebar-bg`, `--nx-row-hover`, `--nx-row-selected` added to it).
- [x] Reduced motion: the drawer has no transition at all, so it opens instantly; token motion block unchanged.
- [x] Personality off: the shell renders no mascots or stickers.
- [x] Flows that worked before still work: e2e `pnpm test:e2e` and `pnpm test:e2e:redesign` pass, apart from the item below.
- [-] Required states per screen: not applicable in phase 1 (old pages keep their own states); each later phase owns its screens.
- [ ] `anti-ui-slop` finish gate: not run in phase 1 (no new screen content yet); due in phase 2 with the conversation home.

Known failure, not caused by this branch: `us90-conversations` US2 (V-C2) fails the same way on master (`toHaveValue` after Stop), and its serial followers do not run. Needs its own triage.

Bugs found by the e2e pass and fixed here with unit tests: provider "Deleted" confirmation lost when the list refetch removed the row (`mutateAsync`), and the shell Ctrl+K stealing the key from the canvas palette on `/`.
