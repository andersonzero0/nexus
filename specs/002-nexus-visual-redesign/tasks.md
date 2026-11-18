---

description: "Task list for NEXUS Visual Redesign and Canvas Workspace"
---

# Tasks: NEXUS Visual Redesign and Canvas Workspace

**Input**: Design documents from `specs/002-nexus-visual-redesign/`

**Prerequisites**: plan.md, spec.md, research.md (R1–R14), data-model.md, contracts/ (design-tokens, canvas-inventory, workspace-storage, backend-usage, canvas-interactions, personality), quickstart.md

**Tests**: Included. The constitution (Principle X) requires unit, integration and E2E tests including negative
cases, and plan.md / research R13 define the unit, E2E, axe and perf suites. Test tasks come first inside each
story and must fail before the implementation tasks that satisfy them.

**Organization**: Tasks are grouped by user story. Phase order follows plan.md "Delivery order" (updated after
`/speckit-analyze`) and spec priorities (P1: US1, US2, US3, US10 → P2: US4, US5, US9, US6 → P3: US7, US8).
US10 comes after US3 because drag-to-empty needs the connect panel; US10 builds the side-panel host, the
management parts of the machine/agent/resource panels and approval settings; US9 adds their live parts.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: User story the task belongs to (US1…US10)
- Every description names the exact file(s)

## Path Conventions

- Frontend only: `apps/web/src/**` (app code), `apps/web/tests/**` (Vitest unit, jsdom; config already includes `tests/**/*.test.{ts,tsx}`)
- Repo-level E2E, two isolated suites (T008):
  - us1–us5: `tests/e2e/playwright.config.ts` (ignores `redesign/**`), run with `pnpm test:e2e` — fresh DB, fixed order
  - redesign: `tests/e2e/redesign/*.spec.ts` with `tests/e2e/redesign/playwright.config.ts`, run with `pnpm test:e2e:redesign` — own DB, data dir, Redis db and ports (`NEXUS_E2E_SUITE=redesign`)
  - "run X + us1–us5 green" in any task means: `pnpm test:e2e:redesign` (or the named spec in it) **and** `pnpm test:e2e`
- Perf: `tests/perf/` (own Playwright config, Polish phase)
- Docs: `docs/adr/`, `docs/frontend-integrations.md`, `docs/design/references/`
- No file under `apps/control-plane`, `apps/agent-runtime` or `packages/*` is changed (FR-034)

## Guardrails that apply to every task

- **SC-008 / FR-007**: `tests/e2e/us1-*.spec.ts … us5-*.spec.ts` are never edited. They depend on: `navigation`
  named "Main"; nav links named exactly "Home", "Agents", "Executions", "Environments", "Resources",
  "Approvals", "Providers", "Settings"; `data-testid="pending-badge"`; on `/` a `data-testid="home-approvals"`
  section with the heading "1 action is waiting for your approval" and zero axe violations; the sign-in field
  labelled "Passphrase"; status text matched with `exact: true` ("running", "available"); every existing
  `data-testid`, dialog name and button name listed in the tasks below.
- **FR-035 / Principle VIII**: no optimistic edges; client pre-checks are UX-only; the server decides. React
  Flow built-in deletion is disabled (`deleteKeyCode={null}`, `remove` changes ignored): a block or line
  disappears only when server data no longer contains it.
- **Principle V**: every browser-persisted value (`nexus.workspace.v1`, `nexus.workspace.selection`,
  `nexus.personality`) and the `open` search param are Zod-validated on read; invalid ⇒ default
  (`contracts/workspace-storage.md`).
- **Terminology** (data-model "Terminology"): UI says "Machine"; data identifiers say `environment` (kinds,
  keys, `data-target-kind`, API). UI-surface file names may say "machine".
- **Source of truth**: HeroUI v3 via its MCP/docs; React Flow via reactflow.dev and the installed `.d.ts`;
  never invent props.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Dependencies, records and guards needed before any code changes

- [X] T001 [P] Capture one screenshot per R1 reference (Linear, Vercel/v0, Raycast, Langflow, Excalidraw, n8n, Piixpal, Stick It Up) into `docs/design/references/` and write `docs/design/references/README.md` with the R1 table (source URL + trait borrowed); local record only, not shipped (FR-036)
- [X] T002 Add exact-pinned dependencies to `apps/web/package.json`: `@xyflow/react` 12.12.x (NOT 13.x), `@dagrejs/dagre` 3.1.x, `lucide-react` 1.74.x, `@fontsource-variable/bricolage-grotesque`, `@fontsource-variable/geist`, `@fontsource-variable/geist-mono`, `@fontsource/geist-pixel` (all 5.3.0); before installing, re-verify license, owner, repository and publish date with `pnpm view <pkg> license version time repository`, and check the React Flow props listed in research R4 exist in the installed `node_modules/@xyflow/react` type definitions; run `pnpm install` (`piixpal` and `stick-it-up` are added in US7, not here)
- [X] T003 [P] Add one row per package from T002 to `docs/frontend-integrations.md` (version, license, purpose, official source, AI integration found per research R14: "docs only" / "no integration available")
- [X] T004 [P] Write `docs/adr/0008-canvas-workspace-and-identity.md`: React Flow 12.12 pin and 13.x revisit, Lucide as single set via `icons.ts`, Bricolage Grotesque / Geist / Geist Mono + Geist Pixel wordmark-only, HeroUI v3 re-theme through tokens, browser-local arrangement `nexus.workspace.v1`, bundled machine connections keyed `conn:<agentId>:env:<envId>` / `conn:<agentId>:res:<resourceId>` (never grant id), gaps G1–G6 decisions from `contracts/backend-usage.md`, canvas status strip vs 001 US7 dashboard reconciliation note, feature 003 for agent conversations
- [X] T005 [P] Verify HeroUI v3 theme CSS variable names through the HeroUI MCP (`@heroui/react-mcp`) or the heroui.com v3 theming docs and the installed `@heroui/styles` CSS, then update the mapping table in `specs/002-nexus-visual-redesign/contracts/design-tokens.md` §3 with the verified names only (no invented variables)
- [X] T006 [P] Add import guards to `apps/web/eslint.config.mjs`: `no-restricted-imports` banning `lucide-react` everywhere except `apps/web/src/shared/ui/icons.ts`; banning `piixpal`, `piixpal/*` and `stick-it-up` outside `apps/web/src/shared/personality/**`; banning `@xyflow/react` outside `apps/web/src/features/workspace/**`; plus `no-restricted-syntax` rejecting string literals that contain raw hex, `oklch(` or `rgb(` colors in `apps/web/src/features/**` (semantic tokens only)
- [X] T007 [P] Add dependency-cruiser rules to `.dependency-cruiser.cjs`: `web-personality-isolated` (only `^apps/web/src/shared/personality/` may resolve to `node_modules/(piixpal|stick-it-up)`) and `web-icons-single-site` (only `^apps/web/src/shared/ui/icons\.ts$` may resolve to `node_modules/lucide-react`); `pnpm depcruise` stays green
- [X] T008 [P] Isolate the redesign E2E suite and create its helpers: (a) make `tests/e2e/env.ts` suite-aware through `NEXUS_E2E_SUITE` (default = current values: DB `nexus_e2e`, data dir `tests/e2e/.data`, Redis db 1, ports 7710/7711; `redesign` = DB `nexus_e2e_redesign`, data dir `tests/e2e/.data-redesign`, Redis db 2, ports 7720/7721, matching `NEXUS_ALLOWED_ORIGINS`); (b) add `testIgnore: ["redesign/**"]` to `tests/e2e/playwright.config.ts` (us1–us5 run alone, unchanged); (c) create `tests/e2e/redesign/playwright.config.ts` (testDir `.`, reuses `../global-setup.ts` and the same web servers from `env.ts`); (d) add root script `test:e2e:redesign` to `package.json`: `NEXUS_E2E_SUITE=redesign node tests/e2e/prepare.ts && NEXUS_E2E_SUITE=redesign playwright test --config tests/e2e/redesign/playwright.config.ts`; (e) create `tests/e2e/redesign/helpers.ts`: `signIn(page)` (same passphrase flow as `tests/e2e/us4-approvals.spec.ts`), `expectNoAxeViolations(page)` (tags `wcag2a`, `wcag2aa`; excludes `[data-live-announcer]` and `iframe`), `setTheme(page, "light" | "dark")`, REST seeders through `page.request` (scripted provider, agent, environment waited until `running`, grant), `resetPlatform(request)` (revoke all active grants, delete agents with history, delete environments with their confirm tokens, delete manual resources and providers — used in `beforeAll` by every spec that needs an empty workspace, never relying on file order), `clearWorkspace(page)` (removes `localStorage["nexus.workspace.v1"]` and `sessionStorage["nexus.workspace.selection"]`), `block(page, kind, name)` locator over `block-agent` / `block-environment` / `block-resource`; verify `pnpm test:e2e` still lists exactly the 5 us* tests

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Tokens, fonts, icons, status vocabulary, WS fan-out, same-browser sync and announcer — used by every story

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [X] T009 Rewrite `apps/web/src/shared/theme/tokens.css` per `contracts/design-tokens.md`: primitives `--nx-p-*` (warm neutral 0–1000, accent scale, status hues); every semantic role of §2 for light on `:root` and dark on `:root.dark, :root[data-theme="dark"]`; HeroUI variable mapping of §3 with the names verified in T005; `--nx-z-{canvas,annotation,edge,block,panel,popover,toast,announcer}` in that order; `@media (prefers-reduced-motion: reduce)` forcing all `--nx-duration-*` to `instant`; `@media (forced-colors: active)` system colors; aliases for the old names (`--nx-font-sans`, `--nx-state-*`, `--nx-shadow-sm/md/lg`, `--nx-ease`, existing `--nx-duration-*`) mapped onto the new roles, kept for one release
- [X] T010 [P] Create `apps/web/src/shared/theme/fonts.css` importing only the `latin` subsets of Bricolage Grotesque, Geist, Geist Mono (variable) and Geist Pixel from Fontsource; define `--nx-font-display`, `--nx-font-ui`, `--nx-font-mono`, `--nx-font-wordmark` with metric-close system fallbacks; `body` uses UI, `h1–h3` display, `code, kbd, pre, samp` mono; import it from `apps/web/src/index.css` before `tokens.css`
- [X] T011 [P] Add an inline theme boot script to `apps/web/index.html` that reads `localStorage["nexus.theme"]` inside `try/catch`, resolves `system` with `matchMedia("(prefers-color-scheme: dark)")`, and sets the `.light`/`.dark` class, `data-theme` and `color-scheme` on `<html>` before first paint — same logic as `resolveTheme`/`applyTheme` in `apps/web/src/shared/theme/index.ts` (no flash of the wrong theme)
- [X] T012 [P] Write `apps/web/tests/theme/contrast.test.ts`: parse `tokens.css`, resolve every role for light and dark (oklch → sRGB), assert every pair in `contracts/design-tokens.md` §4 (`ink-1`/`ink-2` on all surfaces and `canvas-bg` ≥ 4.5:1; `accent-ink` on `accent` ≥ 4.5:1; `status-*-ink` on `status-*-soft` ≥ 4.5:1; `status-*` on `surface-1/2` ≥ 3:1; `focus` on every surface ≥ 3:1; `edge`, `edge-active` on `canvas-bg` ≥ 3:1; `line-strong` ≥ 3:1; `ink-1` on each `annotation-*` ≥ 4.5:1)
- [X] T013 [P] Create `apps/web/src/shared/ui/icons.ts` — the only `lucide-react` import site — re-exporting named product icons (agent, machine, desktop, browser, terminal, folder, plug, shield, play, stop, restart, edit, delete, approval, link, unlink, search, plus, fit, tidy, note, text, arrow, rect, group, theme, sign-out and one per status) with stroke `var(--nx-icon-stroke)` (1.75), sizes from `--nx-icon-sm/md/lg` (14/16/20 px), `aria-hidden` by default
- [X] T014 [P] Create `apps/web/src/shared/ui/status-vocabulary.ts`: one table per domain of data-model §4 (execution state incl. `outcome unknown`, environment state `ENVIRONMENT_STATES`, resource status, agent status, connection state, approval status) mapping each value to `{ label, icon, tone }`; labels MUST equal the exact strings the current UI renders (e.g. "running", "available", "waiting for approval", "completed") because us1–us5 E2E match them with `exact: true`; capitalization only via CSS
- [X] T015 [P] Write `apps/web/tests/theme/status-vocabulary.test.ts`: every enum value exported by `@nexus/contracts` for those domains is covered; no two values in one domain share an icon (FR-006); labels equal the current strings
- [X] T016 Create `apps/web/src/shared/ui/status-mark.tsx`: `StatusMark({ domain, value, reason?, size?, testId? })` renders icon + text label + tone from `--nx-status-*` (never color alone); forced colors keep icon and label (depends on T013, T014)
- [X] T017 [P] Write `apps/web/tests/ws/fan-out.test.ts` through the `createSocket` seam of `apps/web/src/shared/ws/client.ts`: two handlers on one topic both receive every event; one `subscribe` frame per topic; `unsubscribe` sent only when the last handler leaves; reconnect re-subscribes each topic once; seq de-duplication and gap fill are per topic, shared by all handlers; a late subscriber receives the cached last snapshot
- [X] T018 Change `NexusWs.subscribe` in `apps/web/src/shared/ws/client.ts` to a per-topic set of handlers with reference counting and last-snapshot replay (wire protocol unchanged); `apps/web/tests/ws-client.test.ts` and T017 pass (depends on T017)
- [X] T019 [P] Create `apps/web/src/shared/sync/broadcast.ts`: `BroadcastChannel("nexus.sync")`, Zod-validated message `{ type: "invalidate", keys: QueryKey[] }` (malformed messages ignored; never carries data), `notifyInvalidate(keys)`, and `useSyncChannel()` that invalidates received keys in TanStack Query; no-op when `BroadcastChannel` is unavailable; unit test `apps/web/tests/sync/broadcast.test.ts`
- [X] T020 [P] Create `apps/web/src/shared/a11y/announcer.tsx`: `AnnouncerProvider` with one polite live region throttled to ≥ 1.5 s between messages with coalescing ("3 changes: …") and one assertive region; `useAnnounce()` → `{ polite(msg), assertive(msg) }`; both regions carry `data-live-announcer`; unit test with fake timers `apps/web/tests/a11y/announcer.test.tsx`
- [X] T021 Mount `AnnouncerProvider` and `useSyncChannel()` in `apps/web/src/app/providers.tsx` (depends on T019, T020)
- [X] T022 Call `notifyInvalidate` with the affected query keys in the `onSuccess` of every existing mutation in `apps/web/src/features/agents/api.ts`, `apps/web/src/features/permissions/api.ts`, `apps/web/src/features/environments/api.ts`, `apps/web/src/features/resources/api.ts`, `apps/web/src/features/providers/api.ts` and `apps/web/src/features/approvals/api.ts` (policies and decisions) (depends on T019)

**Checkpoint**: `pnpm --filter @nexus/web typecheck lint test` and `pnpm depcruise` green; the app looks re-themed already through HeroUI variables.

---

## Phase 3: User Story 1 — One new identity across every screen (Priority: P1) 🎯 MVP

**Goal**: Every existing screen shares one typeface system, icon set, palette, spacing and component look in light and dark, with nothing lost.

**Independent Test**: Walk every screen in both themes; same type, icons, colors, spacing; every previous action still works (us1–us5 E2E unchanged); axe clean.

### Tests for User Story 1

- [X] T023 [P] [US1] Write `tests/e2e/redesign/identity.spec.ts`: for sign-in, `/`, `/agents`, `/executions`, one `/executions/$executionId`, `/environments`, `/resources`, `/approvals`, `/providers`, `/settings`, in light and dark — computed `h1` font-family contains "Bricolage Grotesque", body text contains "Geist", ids/logs use "Geist Mono"; every rendered icon `svg` has class `lucide`; every status shows text plus icon; first visit with `colorScheme: "dark"` emulation and no stored preference starts dark; switching to light in the shell persists after reload; zero axe violations (helpers from T008)

### Implementation for User Story 1

- [X] T024 [US1] Rebuild the app shell in `apps/web/src/app/layout.tsx`: rail nav with icon + text per item, Geist Pixel "NEXUS" wordmark, theme switch icon button named "Theme: <current>" cycling system/light/dark, connection state shown with `StatusMark`, compact top bar on small screens; MUST keep `navigation` "Main", the eight link names exactly, `data-testid="pending-badge"` with its `aria-label`, the "Sign out" button and the skip link to `#main`; MUST NOT add any always-present control named "Close", "Delete", "Edit", "Start", "Stop", "Cancel", "Details", "Access", "Change", "Verify" or "Run task" (would make us1–us5 locators ambiguous)
- [X] T025 [P] [US1] Restyle `apps/web/src/shared/ui/dialog.tsx` (`Dialog`, `Chip` tones read `--nx-status-*`) and `apps/web/src/shared/ui/states/index.tsx` + `apps/web/src/shared/ui/states/page-layout.tsx` (display-face title, description, actions slot; Loading/Empty/Error/Success with icons) keeping all exported props, headings and accessible names
- [X] T026 [P] [US1] Move `SettingsPage` and `ThemeControl` from `apps/web/src/app/router.tsx` into `apps/web/src/features/settings/settings-page.tsx` with a restyled "Appearance" section (theme segmented control); router imports it; route `/settings` unchanged
- [X] T027 [P] [US1] Restyle sign-in/setup in `apps/web/src/features/settings/auth/auth-forms.tsx` and `apps/web/src/app/auth-gate.tsx` (wordmark, display title, calm surface) keeping the "Passphrase" label and the submit button names
- [X] T028 [P] [US1] Restyle `apps/web/src/features/agents/agents-page.tsx`, `agent-form.tsx`, `access-view.tsx`, `memory/memory-panel.tsx`: statuses via `StatusMark`, icons via `icons.ts`, tokens only; keep `agent-row`, `access-view`, `access-resource`, `no-resources`, dialogs "Create agent" / `Edit …` / `What “…”`, buttons "Create agent", "Run task", "Access", "Edit", "Delete"
- [X] T029 [P] [US1] Restyle `apps/web/src/features/executions/{execution-page,timeline,run-task-dialog}.tsx` and `apps/web/src/features/monitor/{monitor,controls,take-control,approval-panel,capture-strip,live-view,input-overlay}.tsx`: execution state via `StatusMark` (keep `execution-status` text), timeline payloads and masked params in mono; keep `timeline` (+ `data-type` entries), `monitor`, `live-view`, `live-phase`, `in-use`, `screenshot-fallback`, `capture-strip`, `capture-view`, `approval-panel`, `params-pending`, `result`; no personality here
- [X] T030 [P] [US1] Restyle `apps/web/src/features/environments/{environments-page,detail,edit-dialog,confirm-dialog,logs}.tsx`: state via `StatusMark` (the `environment-row` must still contain the exact text "running"), utilization gauges with tokens; keep `environment-row`, `environment-detail`, `status-reason`, `utilization`, `utilization-unavailable`, `env-resource`, `env-logs`, `no-logs`, `active-executions`, `affected-executions`, `agents-losing-access`, heading "No environments yet", dialogs "New environment", "Stop this environment?", "Delete this environment?", buttons "New environment", "Create and start", "Start", "Stop", "Stop anyway", "Delete environment", "Delete anyway", "Show logs", "Details", "Save changes"
- [X] T031 [P] [US1] Restyle `apps/web/src/features/resources/{resources-page,resource-detail,filters,manual-form}.tsx`: status via `StatusMark` (exact text "available" kept), keep `resource-row`, `resource-detail`, `resource-agent`, `filter-count`, dialog "Register a resource", buttons "Register a resource", "Register", "Delete resource", "Access"
- [X] T032 [P] [US1] Restyle `apps/web/src/features/approvals/{approvals-page,approval-card,policies-panel,home-approvals}.tsx`: approval status via `StatusMark`, params in mono; keep `approval-card`, `approval-agent`, `approval-operation`, `approval-resource`, `approval-params`, `pending-approvals`, `policies-panel`, `policy-row`, `home-approvals` (and its heading text), list "Decided approvals", form "New approval policy", buttons "Approve", "Reject", "Add policy", "Add a setting"
- [X] T033 [P] [US1] Restyle `apps/web/src/features/permissions/{grant-dialog,revoke-button}.tsx` keeping dialogs "Give an agent access" / "Change access", groups "Needs a grant on a resource" / "Works anywhere", checkbox names ("See the screen", "Use mouse and keyboard", tool keys), buttons "Give access to a resource", "Grant access", "Change", "Revoke", "Confirm: revoke now"
- [X] T034 [P] [US1] Restyle `apps/web/src/features/providers/providers-page.tsx` keeping heading "Model providers", empty heading "No providers yet", dialog "Add model provider", buttons "Add provider", "Verify", "Delete credential", testid `provider-row`
- [X] T035 [US1] Sweep `apps/web/src/features/**` and `apps/web/src/app/**` for leftover default look (Tailwind color utilities bypassing tokens, inline colors, emoji/glyph icons, ad-hoc font overrides) and fix; `pnpm --filter @nexus/web lint typecheck test` green
- [X] T036 [US1] Run `tests/e2e/us1-agent-run.spec.ts` … `tests/e2e/us5-env-lifecycle.spec.ts` unchanged (`pnpm test:e2e`) and `tests/e2e/redesign/identity.spec.ts` (`pnpm test:e2e:redesign`); fix regressions in the restyled components only, never in the us* specs (SC-008)

**Checkpoint**: US1 shippable on its own — the complaint "sem personalidade" addressed on every existing screen.

---

## Phase 4: User Story 2 — See and arrange everything on an infinite canvas (Priority: P1)

**Goal**: `/` becomes a pannable, zoomable canvas of agent, machine and resource blocks, arranged and remembered, live-updated, searchable, with create/delete from the canvas and a first-run guide.

**Independent Test**: With some agents/environments/resources, drag, pan, zoom, reload → same arrangement; create a block from the canvas and find it on its list page.

### Tests for User Story 2

- [X] T037 [P] [US2] Write `apps/web/tests/workspace/arrangement-schema.test.ts`: `ArrangementSchema` accepts valid documents and rejects `zoom` outside `[0.1, 2]`, non-finite numbers, a `BlockKey` not matching `^(agent|env|res):[0-9a-f-]{36}$`, more than 2 000 `blocks` entries, more than 500 annotations, `panelWidth` outside `[320, 1200]`; defaults `annotationsHidden = false`, `panelWidth = 480`; randomized round-trip `parse(serialize(a))` deep-equals `a` (generator loop, no new dependency); `SelectionSchema` rejects > 200 items, unknown key formats and other versions (⇒ default), and selected keys of missing entities are dropped
- [X] T038 [P] [US2] Write `apps/web/tests/workspace/arrangement-store.test.ts`: missing key ⇒ empty arrangement; invalid JSON or schema ⇒ discarded with `console.warn("workspace arrangement discarded", issues)`; `localStorage` throwing ⇒ in-memory with a single "Layout won't be remembered in this browser" notice; writes debounced 300 ms and flushed on `pagehide`; a `storage` event is applied only when its `updatedAt` is newer and no drag/edit is in progress; a block entry is pruned only after its entity is absent from two consecutive successful fetches; annotations are never pruned; no server data (names, statuses, grants) is ever written
- [X] T039 [P] [US2] Write `apps/web/tests/workspace/graph.test.ts`: `deriveBlocks()` makes `agent:<id>` blocks; `env:<id>` blocks whose ports are the resources with `originKind = "environment" ∧ originId = E` or manual with `config.environmentId = E`; `res:<id>` blocks for all other resources; facts per data-model §2.1 (agent: model, effort, provider; machine: OS from template `name` + `manifest.image.base`, configured CPU/memory, live CPU %/memory, `null` utilization ⇒ "unavailable", never 0)
- [X] T040 [P] [US2] Write `apps/web/tests/workspace/layout-placement.test.ts`: dagre first layout puts agents left of machines/resources with no overlapping boxes; the free-slot finder never intersects an existing box + margin and never moves existing blocks
- [X] T041 [P] [US2] Write `apps/web/tests/workspace/describe.test.ts`: `describeBlock` / `describePort` produce plain sentences (e.g. "Lab Desktop — desktop, available, in use"; agent "Researcher, agent, enabled, model …, effort …")
- [X] T042 [P] [US2] Write `tests/e2e/redesign/canvas.spec.ts` (quickstart R2): `beforeAll` calls `resetPlatform` (T008) so the workspace is empty regardless of file order ⇒ `first-run` shown; create an agent and an environment from the canvas create menu ⇒ blocks with no overlap and both listed on `/agents` and `/environments`; drag, pan, zoom, reload ⇒ identical positions and viewport; an agent created on `/agents` in a second tab (same context, `BroadcastChannel` path) appears within 2 s without overlap; **poll path (SC-006)**: from a second `browser.newContext()` create 20 agents one by one through the API and measure each one's time to appear on the first context's canvas ⇒ at least 19 of 20 within 2 s; `Ctrl/⌘+K` + name centers and highlights the block; "Fit everything" and "Tidy up" work; a new browser context gets a non-overlapping automatic layout (SC-010); agent block shows name/model/effort, machine block OS/CPU/memory/resources (FR-042); deleting from a block menu removes it; **small screen**: a context with viewport 390 × 844 and `hasTouch` renders the canvas, tap selects a block, its menu and "Open" work, list pages remain reachable from the compact nav (edge case "small screens and touch"); axe clean in light and dark

### Implementation for User Story 2

- [X] T043 [P] [US2] Implement `apps/web/src/features/workspace/model/arrangement-schema.ts` exactly as `contracts/workspace-storage.md`, with these constraints verbatim: `version` literal `1` (+ `migrate(raw)` hook for older versions); `viewport.zoom` finite in `[0.1, 2]`; `blocks` record keyed by `^(agent|env|res):[0-9a-f-]{36}$` with finite `{x, y}`, ≤ 2 000 entries; `annotations` ≤ 500; `note` `w` ≥ 120, `h` ≥ 80, `text` ≤ 4 000 chars; `text` `w` ≥ 40, `text` ≤ 1 000 chars, `size` `"s" | "m" | "l"`; `rect` `w`, `h` ≥ 40, `style` `"solid" | "dashed"`; `arrow` `x2`, `y2` finite, `head` `"end" | "both" | "none"`; `group` `w` ≥ 200, `h` ≥ 140, `label` ≤ 80 chars; common `id` uuid, `z` integer, `color` one of `paper | sun | mint | sky | rose | ink`; `annotationsHidden` default `false`; `panelWidth` in `[320, 1200]` default 480; `updatedAt` ISO date-time; plus `SelectionSchema` for `sessionStorage["nexus.workspace.selection"]` (`version` literal 1, `selected` ≤ 200 block keys or annotation uuids; invalid ⇒ `{ version: 1, selected: [] }`)
- [X] T044 [US2] Implement `apps/web/src/features/workspace/model/arrangement-store.ts` (key `nexus.workspace.v1`): read algorithm, 300 ms debounced write with `updatedAt`, synchronous `pagehide` flush, `storage`-event merge (newest wins, ignored mid-drag/edit), two-fetch prune rule, in-memory fallback with one-time notice (depends on T043)
- [X] T045 [P] [US2] Implement `apps/web/src/features/workspace/model/graph.ts`: `deriveBlocks(agents, agentDetails, environments, environmentDetails, templates, resources)` → `Block[]` with `ResourcePort[]` (data-model §2.1/§2.2); `belongsToEnvironment(resource, envId)` as a pure function mirroring the control-plane `followsEnvironment` rule (originKind/originId, or manual `config.environmentId`) — the web must not import control-plane code
- [X] T046 [P] [US2] Implement `apps/web/src/features/workspace/model/describe.ts` (`describeBlock`, `describePort`) as the single source of block/port a11y sentences
- [X] T047 [P] [US2] Implement `apps/web/src/features/workspace/model/layout.ts` (dagre left-to-right, run only on first open with no arrangement and on "Tidy up") and `apps/web/src/features/workspace/model/placement.ts` (grid free-slot finder near the kind's column for items that arrive later)
- [X] T048 [US2] Create `apps/web/src/features/workspace/registry.ts` with the `BlockKindDefinition` type of data-model §2.7 (`kind`, `available()`, `label`, `icon`, `QuickCreateForm`, `ports(block)`, `canConnectFrom(kind)`, `describe(block)`, `panel`) and register `agent`, `environment` (label "Machine"), `resource` (depends on T045, T046)
- [X] T049 [US2] Implement `apps/web/src/features/workspace/data/use-workspace-data.ts`: polls only `GET /agents` with a 2 s `refetchInterval` while the canvas is mounted and `document.visibilityState === "visible"` (G1a); agent details (for `modelSettings.effort`) are **not** polled — one `useQueries` entry per agent with query key `["agents", "detail", id, updatedAt]`, so a detail is refetched only when that agent's `updatedAt` in the summary changes; `/environments` + details, `/environment-templates`, `/resources` from cache + WS; returns derived blocks; the only module where canvas polling lives; unit-test in `apps/web/tests/workspace/graph.test.ts` (or a sibling) that 100 agents with unchanged `updatedAt` cause zero detail requests per poll tick
- [X] T050 [US2] Implement `apps/web/src/features/workspace/data/use-live-workspace.ts`: subscribe `environments` and `resources` through the fan-out `NexusWs` (status, `environment.utilization`, `environment.removed`, `resource.changed`, `resource.removed`), update the query cache, refetch every workspace query on reconnect, expose `WorkspaceSyncState { ws, stale }` (data-model §2.6), announce "{Kind} {name} added/removed" and "{Env} is {state}" (+ reason when failed) through `useAnnounce` (depends on T018, T020, T049)
- [X] T051 [US2] Create memoized node components in `apps/web/src/features/workspace/nodes/`: `agent-node.tsx` (name, model, effort, provider label, `StatusMark`; `data-testid="block-agent"`, `data-id`; one source handle), `environment-node.tsx` (OS, configured CPU/memory, use or "unavailable", list of resource ports; `block-environment`), `resource-port.tsx` (focusable target handle; `port-resource`, `data-id`; name from `describePort`), `resource-node.tsx` (`block-resource`; one target handle); tokens only, no personality (depends on T046)
- [X] T052 [US2] Implement `apps/web/src/features/workspace/canvas.tsx` with `@xyflow/react` 12.12: `data-testid="workspace-canvas"`, `aria-label="Workspace canvas"` + `aria-describedby` keyboard help, `nodesFocusable`, `edgesFocusable`, `autoPanOnNodeFocus`, `ariaLabelConfig`, `onlyRenderVisibleElements`, dot `Background`, `MiniMap` and `Controls` with accessible names, z-order from `--nx-z-*`, `onNodeDragStop` and `useOnViewportChange` persisted through arrangement-store, reconcile + free-slot placement when data changes, labels hidden at low zoom; touch: pan/zoom and tap-to-select; **built-in deletion disabled**: `deleteKeyCode={null}` and `remove` changes from `onNodesChange`/`onEdgesChange` ignored, so nothing disappears without server confirmation (`contracts/canvas-interactions.md` §3); selection mirrored to `sessionStorage["nexus.workspace.selection"]` through `SelectionSchema` (depends on T044, T047, T048, T051)
- [X] T053 [P] [US2] Implement `apps/web/src/features/workspace/toolbar.tsx` (`role="toolbar"` "Canvas tools", `data-testid="canvas-toolbar"`): "+" (create), "Fit everything", "Tidy up", zoom in/out/reset, search
- [X] T054 [P] [US2] Implement `apps/web/src/shared/ui/command-palette.tsx` (`Ctrl/⌘+K`): search items by name and jump (caller-provided `onJump` → `setCenter` + transient highlight), plus caller-provided "New …" actions; HeroUI v3 components verified via MCP
- [X] T055 [P] [US2] Extract `CreateEnvironmentDialog` from `apps/web/src/features/environments/environments-page.tsx` into `apps/web/src/features/environments/create-dialog.tsx`, and the inline create/edit/disable/delete dialogs from `apps/web/src/features/agents/agents-page.tsx` into `apps/web/src/features/agents/dialogs.tsx`; pages import them; dialog/button names unchanged ("New environment", "Create and start", "Create agent", "Edit agent", `Disable “…”?`)
- [X] T056 [US2] Implement `apps/web/src/features/workspace/create/create-menu.tsx`: popover at the click spot from "+" or double-click on empty canvas, listing registry kinds (agent, machine, manual resource); each entry opens the existing create dialog (T055, `ManualResourceDialog` from `apps/web/src/features/resources/manual-form.tsx`) and, once the server returns the new id, stores the block position at the click spot; failure or cancel places nothing (FR-011) (depends on T048, T055)
- [X] T057 [US2] Add a block menu (⋯) with "Delete…" to agent, environment and resource blocks in `apps/web/src/features/workspace/nodes/` using the existing confirmations (agent dialogs from T055, `ConfirmDialog` from `apps/web/src/features/environments/confirm-dialog.tsx`, `DeleteResourceDialog`); the block disappears from derived data, not optimistically
- [X] T058 [P] [US2] Implement `apps/web/src/features/workspace/first-run.tsx` (`data-testid="first-run"`, region "Get started") shown when there are no agents, environments or resources: "Create your first agent" and "Create a machine" open the matching create-menu entries; leaves an empty slot for the US7 character (FR-014)
- [X] T059 [P] [US2] Implement `apps/web/src/features/workspace/stale-bar.tsx` (`data-testid="workspace-stale"`, `role="status"`, "Out of date — reconnecting") driven by `WorkspaceSyncState.stale`; announces "Workspace is out of date, reconnecting" / "Workspace is up to date"
- [X] T060 [US2] Implement `apps/web/src/features/workspace/workspace-page.tsx` composing canvas, toolbar, stale bar, first-run, command palette and `<HomeApprovals />` (kept as the "Needs your attention" tray with `data-testid="home-approvals"` so `tests/e2e/us4-approvals.spec.ts` stays green), and route `/` to it in `apps/web/src/app/router.tsx` replacing `HomePage`; nav link name stays "Home" (depends on T052–T059)
- [X] T061 [US2] Make `/` axe-clean in light and dark (React Flow controls, minimap, handles and attribution named or hidden; dot/edge contrast) and run `tests/e2e/redesign/canvas.spec.ts` + `tests/e2e/us1-*.spec.ts` … `us5-*.spec.ts` green

**Checkpoint**: Canvas usable as the main screen; list pages unchanged.

---

## Phase 5: User Story 3 — Draw a line to give or take away access (Priority: P1)

**Goal**: Drawing agent → port / machine / standalone resource creates grants through an inline panel; one bundled line per agent–machine; select to change/remove (with Undo); refusals explained; keyboard route included.

**Independent Test**: Connect an agent to an environment's desktop, run a task that uses it; delete the line mid-task ⇒ next action refused, access views agree.

### Tests for User Story 3

- [X] T062 [P] [US3] Write `apps/web/tests/workspace/bundles.test.ts`: `deriveConnections(grants, blocks)` — all active resource grants of one agent on one machine ⇒ one connection `conn:<agentId>:env:<envId>` with 1–n members; standalone resource ⇒ `conn:<agentId>:res:<resourceId>`; union of members equals the active grants (each grant in exactly one connection; no client-only connection); a PATCH that returns a new grant id keeps the key; label "Screen: see, use · Browser: read" truncated with "+n"; states `active` / `partly_unavailable` / `unavailable` / `busy`; `asksApproval` from effective policies; tool grants (`targetKind = "tool"`) ignored
- [X] T063 [P] [US3] Write `apps/web/tests/workspace/connection-rules.test.ts`: duplicate pair ⇒ open existing ("{Agent} already uses {Resource}. Change it here."); `status !== "available"` ⇒ "{Resource} is {status}. Start {Environment} first."; agent `toolKeys` × `/tools` `resourceType` has no match ⇒ "{Agent} has no {type} tool. Add one in the agent's settings, then connect."; zero capabilities ⇒ confirm disabled with "Choose at least one thing {Agent} may do."; server errors (`VERSION_CONFLICT`, `RESOURCE_UNAVAILABLE`, validation) mapped to plain text
- [X] T064 [P] [US3] Write `apps/web/tests/workspace/machine-grant-plan.test.ts`: sequential `POST /grants` per selected section; on any failure a compensating `DELETE` (newest first) for every grant created in the attempt and an error naming the resource and reason; **compensation failure**: a compensating `DELETE` that fails ends in `compensation_failed` with the list of grants still active and the reason, and the result never says "Nothing was changed" (data-model §2.5b); bundle change diff (add ⇒ POST, change ⇒ PATCH, cleared ⇒ DELETE) with the same compensation rules for additions; "Remove all" revokes every member; undo re-creates them
- [X] T065 [P] [US3] Write `tests/e2e/redesign/connections.spec.ts` (quickstart R3 1–4): drag the agent handle to the Desktop port ⇒ connect panel with defaults and approval markers ⇒ "See the screen" + "Use mouse and keyboard" ⇒ Confirm ⇒ labelled line and the same grant in the agent access view; remove the line during a running task ⇒ the next desktop action is refused and the timeline says so; Undo offered for 8 s; agent without a browser tool on a Browser port ⇒ refused, no grant created; same grant created in another tab while the panel is open ⇒ "already uses"; ≤ 3 actions to grant and ≤ 2 to remove (SC-003); **no silent deletion**: focusing a line or a block and pressing `Backspace`/`Delete` never removes it — the line stays until "Remove access" is confirmed and `DELETE /grants/:id` returns, and `GET /grants?active=true` is unchanged before that
- [X] T066 [P] [US3] Write `tests/e2e/redesign/machine-connections.spec.ts` (quickstart R3 5): drop on the machine ⇒ sections screen/browser/terminal/files ⇒ choose screen + browser ⇒ one line labelled "Screen: … · Browser: …" and two grants in the access view; change the browser part; "Remove all access" revokes both; Undo restores; second `POST /grants` forced to fail with `page.route` ⇒ first grant withdrawn, error names the resource, no line drawn (FR-043, SC-013 grant part); second `POST` and the compensating `DELETE` both forced to fail ⇒ panel warns "It is still active — remove it from the line" naming the surviving grant, an assertive announcement is made, and the line drawn matches `GET /grants?active=true` (truthful)

### Implementation for User Story 3

- [X] T067 [US3] Add `grantKeys` and `useGrants({ active: true })` (`GET /grants?active=true`) to `apps/web/src/features/permissions/api.ts`; include `grantKeys` in `useRefreshAccess` invalidation and in `notifyInvalidate`
- [X] T068 [US3] Extract the grant form from `apps/web/src/features/permissions/grant-dialog.tsx` into `apps/web/src/features/permissions/grant-form.tsx` (rows from `capabilityRows`, `restrictionFieldsFor`, defaults, approval markers — `grant-model.ts` stays the one rule source) used by `GrantDialog` and the canvas panels; GrantDialog names and labels unchanged; `apps/web/tests/grant-model.test.ts` and `grant-model-approvals.test.ts` green
- [X] T069 [P] [US3] Implement `apps/web/src/features/workspace/model/bundles.ts` (`deriveConnections`, labels, states, a11y sentence "{Agent} can use {Machine}: screen (see, use mouse and keyboard), browser (read pages)") to pass T062
- [X] T070 [P] [US3] Implement `apps/web/src/features/workspace/model/connection-rules.ts` (non-authoritative pre-checks and the refusal/server-error messages of `contracts/canvas-interactions.md` §5) to pass T063
- [X] T071 [P] [US3] Implement `apps/web/src/features/workspace/model/machine-grant-plan.ts` (apply / compensate / diff per data-model §2.5b, including the `compensation_failed` outcome with the surviving grants and the messages of `contracts/canvas-interactions.md` §4/§5) to pass T064
- [X] T072 [US3] Extend `apps/web/src/features/workspace/data/use-workspace-data.ts` with grants (2 s visible-only refetch, G1b), `/tools`, `/approval-policies`, feeding `deriveConnections`; in `use-live-workspace.ts` refetch grants immediately when a `resource.changed` `agentCount` differs from the cache and on every reconnect (depends on T067, T069)
- [X] T073 [US3] Implement `apps/web/src/features/workspace/edges/connection-edge.tsx`: label, states (active; unavailable dashed; busy 1.6 s pulse that becomes a static style under reduced motion; asks-approval mark), `data-testid="edge-connection"` with `data-agent`, `data-target-kind` (`environment` | `resource`), `data-target`, aria-label from bundles, `elevateEdgesOnSelect`; connections to deleted items vanish with them, to unavailable resources stay and show unavailable (FR-019) (depends on T069)
- [X] T074 [US3] Implement `apps/web/src/features/workspace/panels/connect-panel.tsx` + `panels/machine-sections.tsx`: non-modal popover `data-testid="connect-panel"` named "Give {agent} access to {resource}" built on `grant-form.tsx`; a machine drop shows one collapsed-but-summarized section per resource with only read-only capabilities pre-selected; a port drop focuses that section; Confirm applies through `machine-grant-plan`; no edge before `201`; ConnectionDraft lifecycle of data-model §2.5 (target/source disappears ⇒ "{Resource} was removed. Nothing was changed."; pair connected meanwhile ⇒ open existing connection) (depends on T068, T070, T071)
- [X] T075 [US3] Implement `apps/web/src/features/workspace/panels/connection-panel.tsx` (`data-testid="connection-panel"`, dialog "Access: {agent} → {resource}"): change capabilities/limits per resource (PATCH), remove per resource and "Remove all access" (`DELETE /grants/:id`, no extra confirmation), Undo toast for 8 s re-creating the same grants (new audited grants); use the HeroUI v3 toast if the MCP/docs confirm one, else a minimal `apps/web/src/shared/ui/toast.tsx`
- [X] T076 [US3] Wire connecting into `apps/web/src/features/workspace/canvas.tsx`: source handle on agents, targets on machine blocks, resource ports and standalone resources (and the reverse direction), `isValidConnection` from connection-rules, `onConnect` opens the connect panel, edge click opens the connection panel, connection editing disabled while `stale`
- [X] T077 [US3] Implement keyboard connect (US6 part delivered in this slice) in `apps/web/src/features/workspace/panels/connect-combobox.tsx`: `C` on a focused agent block, machine block or resource port opens "Connect to…" with compatible counterparts (machines listed as "{Machine} — all resources") ⇒ connect panel; `Enter` on a focused edge opens the connection panel; `Delete`/`Backspace` opens it with "Remove access" focused; `Esc` cancels a draft with nothing created; also reachable from the block menu "Connect to…"
- [X] T078 [US3] Announce connection created / changed / removed / refused, whole-machine partial refusal and failed withdrawal (assertive) with the templates of `contracts/canvas-interactions.md` §4 through `useAnnounce` in `apps/web/src/features/workspace/panels/connect-panel.tsx` and `connection-panel.tsx`
- [X] T079 [US3] Run `tests/e2e/redesign/connections.spec.ts`, `machine-connections.spec.ts`, `tests/e2e/us3-permissions.spec.ts` and `us4-approvals.spec.ts` green; confirm agent/resource access views and the canvas show the same grant set (US3-AS5)

**Checkpoint**: Canvas MVP (US1 + US2 + US3) — the headline interaction works.

---

## Phase 6: User Story 10 — Do everything from the canvas, quickly (Priority: P1)

**Goal**: Quick create with defaults at the click spot, drag-a-line-into-empty-space create-and-connect, Models panel (and inline model in agent creation), side-panel host with machine/agent management and per-resource approval settings, status strip, one-click return from outside pages, reserved block kinds.

**Independent Test**: From an empty workspace with no model connection, using only the canvas: connect a model, create an agent and a machine, connect them, set one action to ask approval, give a task — no list page visited.

### Tests for User Story 10

- [X] T080 [P] [US10] Write `apps/web/tests/workspace/registry.test.ts`: reserved kinds `integration` and `host` are registered with `available() === false` and rendered disabled in the create menu ("coming with integrations"); `canConnectFrom` filters drag-to-empty to compatible kinds (agent ⇒ `environment` "Machine", manual `resource`)
- [ ] T081 [P] [US10] Write `tests/e2e/redesign/quick-create.spec.ts`: `beforeAll` calls `resetPlatform` (T008) so no provider exists ⇒ "+" → Agent shows inline "Connect a model" (base URL prefilled `http://127.0.0.1:11434/v1`; the E2E stack uses the scripted provider kind) ⇒ agent created at the click spot; "+" → Machine → Create in 3 actions with name "Machine N", template `linux-desktop`, and the Medium preset — assert the CPU/memory shown in the form equal the clamped preset (`min(2 CPU / 4096 MB, template manifest limits, host capacity)` as computed by the form from `GET /environment-templates`) and that the created environment has exactly those values, never hard-coded 2/4096; drag the agent's line into empty space ⇒ "New machine" ⇒ block `creating` while the connect panel is open ⇒ line appears once it is running; cancelling creates nothing; machine "Add resource" → terminal; Models panel add / verify / edit / remove; machine panel "Approvals" tab sets "Download files" to ask and `/approvals` policies show the same; status strip counts update; Settings, `/executions` and the live monitor opened from the canvas return through "Back to workspace" to the same viewport (SC-014 partial, SC-015 ≤ 3 actions)

### Implementation for User Story 10

- [X] T082 [US10] Register reserved `integration` and `host` kinds (`available: () => false`) in `apps/web/src/features/workspace/registry.ts` and render them disabled in the create menu (FR-053)
- [ ] T083 [P] [US10] Add to `apps/web/src/features/providers/api.ts`: `useUpdateProvider` (`PATCH /providers/:id`), `useRefreshModels` (`GET /providers/:id/models?refresh=true`), `useSetModelPricing` (`PATCH /providers/:id/models/:modelId/pricing` with `{ inputPerMTok, outputPerMTok, cacheReadPerMTok? }`), each calling `notifyInvalidate`
- [ ] T084 [P] [US10] Extract the add / verify / delete provider forms and the provider row from `apps/web/src/features/providers/providers-page.tsx` into `apps/web/src/features/providers/provider-forms.tsx`; page names and testids unchanged
- [ ] T085 [US10] Implement `apps/web/src/features/workspace/side/side-panel.tsx`: right-docked, resizable (`panelWidth` in `[320, 1200]`, default 480, persisted in the arrangement), `Esc` closes and returns focus to the originating block, open state mirrored in the router search param `open` (`env:<id>` | `agent:<id>` | `res:<id>` | `models`, Zod-validated), never changes the canvas viewport or selection (FR-047), full width on small screens
- [ ] T086 [US10] Implement `apps/web/src/features/workspace/side/models-panel.tsx` (`data-testid="models-panel"`, `complementary` "Model connections"; opened from toolbar "Models" and create menu "Model connection"): list, add, verify, edit, remove, refresh models, set pricing, built on `provider-forms.tsx` (depends on T083, T084, T085)
- [ ] T087 [P] [US10] Implement `apps/web/src/features/workspace/create/quick-model.tsx`: asks kind and either base URL (prefilled `http://127.0.0.1:11434/v1` for local kinds) or secret; label defaulted; verification runs on save
- [ ] T088 [US10] Implement `apps/web/src/features/workspace/create/quick-agent.tsx`: asks name + model (pre-selected: first `valid` provider's default model); defaults short instructions, memory mode, limits, tools = those matching existing resource types (tools never grant access); shows the quick-model step inline when no `valid` provider exists; shares the Zod schema of `apps/web/src/features/agents/agent-form.tsx`; "Advanced" opens the full form (depends on T087)
- [ ] T089 [P] [US10] Implement `apps/web/src/features/workspace/create/quick-machine.tsx`: name pre-filled "Machine N", template `linux-desktop`, size preset Medium (2 CPU / 4096 MB, clamped to the template manifest and host capacity), default resolution, start now; reuses `buildCreateBody`; offers "Prepare image" (`POST /environment-templates/:id/prepare`, progress from `template.image_progress`) when the image is missing
- [ ] T090 [P] [US10] Implement `apps/web/src/features/workspace/create/quick-resource.tsx`: type terminal | filesystem, defaulted name, bound to the machine it is created from; reuses `buildManualBody`; reached from the machine block "Add resource" and the port menu, where edit, delete and take control of a resource also live
- [ ] T091 [US10] Upgrade `apps/web/src/features/workspace/create/create-menu.tsx` to the quick forms (≤ 3 actions with defaults), add the `Shift+A` and command-palette "New …" entry points and a filtered mode for drag-to-empty (depends on T082, T088, T089, T090)
- [ ] T092 [US10] Implement drag-a-line-into-empty-space in `apps/web/src/features/workspace/canvas.tsx`: `onConnectEnd` with no target ⇒ filtered create menu at the drop point ⇒ after creation the connect panel opens for the new target; for a `creating` machine the chosen grants are held and submitted once its resources exist and are `available`; if the machine fails nothing is granted and the block shows the reason with retry/edit/delete; cancel ⇒ nothing created and the draft line disappears (QuickCreateDraft, data-model §2.8)
- [ ] T093 [US10] Implement `apps/web/src/features/workspace/side/approval-settings.tsx`: for one resource, each capability with an "Asks for approval" switch and expiry (`EXPIRY_CHOICES`), backed by resource-specific `POST /approval-policies { resourceId, capabilityKey, requiresApproval, expiryS? }` and `PATCH/DELETE /approval-policies/:id` ("Reset" deletes the override); same rules and wording as `apps/web/src/features/approvals/policies-panel.tsx` via `approval-model.ts` (FR-052)
- [ ] T094 [US10] Create `apps/web/src/features/workspace/side/machine-panel.tsx` (`data-testid="machine-panel"`, `complementary` "Machine: {name}") with tabs Details (OS, CPU/memory, resources, agents with access, edit/delete) and Approvals (T093); `apps/web/src/features/workspace/side/resource-panel.tsx` for standalone resources (`data-testid="resource-panel"`, `complementary` "Resource: {name}"; details + Approvals); `apps/web/src/features/workspace/side/agent-card.tsx` (`data-testid="agent-card"`, `complementary` "Agent: {name}") with edit (`AgentForm`), enable / disable (cancel or let finish), delete (with history option), Memory tab (`memory-panel.tsx`: view, clear, delete item) and "Give a task" (`RunTaskDialog`); opened by double-click or the block "Open" button (depends on T085, T093)
- [ ] T095 [P] [US10] Implement `apps/web/src/features/workspace/status-strip.tsx`: live counts of running tasks, pending approvals and machines up, each a button that jumps to / filters the matching blocks
- [ ] T096 [P] [US10] Create `apps/web/src/shared/ui/back-to-workspace.tsx` and place it on `apps/web/src/features/settings/settings-page.tsx`, the `/executions` list and `/executions/$executionId` in `apps/web/src/features/executions/execution-page.tsx`; returning restores the persisted viewport and the selection read from `sessionStorage["nexus.workspace.selection"]` **through `SelectionSchema`** (invalid ⇒ no selection; keys of missing entities dropped); the canvas toolbar links to Settings, execution history and the live monitor in one action, and declares a reserved "Audit trail" entry that stays hidden until a route for it exists (feature 001 delivers it; FR-048)
- [ ] T097 [US10] Run `tests/e2e/redesign/quick-create.spec.ts` plus `tests/e2e/us1-*.spec.ts` … `us5-*.spec.ts` green

**Checkpoint**: All P1 stories done — canvas is the place to build NEXUS.

---

## Phase 7: User Story 4 — Run an environment right from its block (Priority: P2)

**Goal**: Live state, failure reason, utilization, exposed resources, users, and start/stop/restart/edit/delete on the machine block with the existing confirmations.

**Independent Test**: From the canvas only: create an environment, stop it while a task waits for approval (confirmation lists it), cancel, confirm, start, delete — resources and connections disappear.

### Tests for User Story 4

- [ ] T098 [P] [US4] Write `apps/web/tests/workspace/environment-node.test.tsx`: utilization `null` ⇒ "unavailable" (never 0); `failed` ⇒ reason visible; buttons offered per state (Start only when stopped/failed; Stop/Restart only when running; all disabled during transitions)
- [ ] T099 [P] [US4] Write `tests/e2e/redesign/environments.spec.ts` (quickstart R4): block goes creating → running with CPU/memory; Stop on the block with a task waiting for approval ⇒ existing confirmation lists the task; Cancel ⇒ nothing; Confirm ⇒ stopped; Start; Delete ⇒ dialog lists agents losing access ⇒ block, ports and lines disappear, agent blocks stay; forced failure (too much memory) ⇒ reason readable on the block

### Implementation for User Story 4

- [ ] T100 [US4] Add lifecycle controls to `apps/web/src/features/workspace/nodes/environment-node.tsx`: Start / Stop / Restart / Edit / Delete through `useEnvironmentLifecycle` (`apps/web/src/features/environments/lifecycle-controls.ts`), `ConfirmDialog` for `409 CONFIRMATION_REQUIRED` with affected executions and agents losing access, `EditDialog` (`edit-dialog.tsx`); buttons disabled during transitions
- [ ] T101 [US4] Show on the environment block: status reason when failed, live CPU/memory from `environment.utilization` (or "unavailable"), exposed resources and "used by" (active executions + agent names from the detail) in `apps/web/src/features/workspace/nodes/environment-node.tsx` (FR-020)
- [ ] T102 [US4] On environment deletion: prune its arrangement entry, ports and connections vanish from derived data, announce, and close an open machine panel with "{Machine} was deleted" in `apps/web/src/features/workspace/data/use-live-workspace.ts` and `side/machine-panel.tsx`
- [ ] T103 [US4] Run `tests/e2e/redesign/environments.spec.ts` and `tests/e2e/us5-env-lifecycle.spec.ts` green

---

## Phase 8: User Story 5 — Watch work and approve from the canvas (Priority: P2)

**Goal**: Agent blocks show activity, ports show in-use, edges show busy, approval pins appear within 2 s and are actionable on the canvas; opening a task returns to the canvas where the user left it.

**Independent Test**: Start a task needing approval; the pin shows within seconds; approve it there; the task resumes; opening the task reaches the live monitor and back.

### Tests for User Story 5

- [ ] T104 [P] [US5] Write `apps/web/tests/workspace/activity.test.ts`: non-terminal `execution.summary_changed` ⇒ debounced (250 ms) `GET /executions/:id` ⇒ `activeResourceId` and `pendingApprovals`; terminal ⇒ in-use cleared; pins grouped by agent and by resource (several ⇒ one pin with count); a pin is not actionable while `stale` or when the approval is no longer `pending` in the latest cache
- [ ] T105 [P] [US5] Write `tests/e2e/redesign/live-work.spec.ts` (quickstart R5): a task needing approval (`browser.download` or `desktop.mouse` with a policy) ⇒ within 2 s a pin on the agent block and the resource port, activity on the agent, port marked in use; the pin keeps the same on-screen size (≥ 24 × 24 px) at minimum zoom and after "Fit everything", with a count badge when two approvals are pending on one agent; pause then resume the task from the activity-line menu; approve from the pin with the same masked params as `/approvals` ⇒ task resumes, marks clear; click the activity line ⇒ live monitor ⇒ "Back to workspace" ⇒ same viewport; WebSocket aborted via `page.route` ⇒ stale bar, approve/reject disabled, cleared after reconnect (FR-023, SC-006)

### Implementation for User Story 5

- [ ] T106 [US5] Extend `apps/web/src/features/workspace/data/use-live-workspace.ts` with the `executions` topic (gap G2): debounced detail refetch for non-terminal executions, derived `activity`, `inUse`, `pendingApprovals`; announce "{Agent} started: {task}" / "{Agent} finished: {state}" only (not every activity change)
- [ ] T107 [P] [US5] Add the activity line to `apps/web/src/features/workspace/nodes/agent-node.tsx` (label from `ACTIVITY_LABEL`, task truncated, link to `/executions/$executionId`, and a menu (⋯) with Cancel / Pause / Resume through `useCancelExecution` / `usePauseExecution` / `useResumeExecution` from `apps/web/src/features/executions/api.ts`, offered per execution state and disabled while `stale`), the in-use mark to `nodes/resource-port.tsx`, and the `busy` state to `edges/connection-edge.tsx`
- [ ] T108 [US5] Implement `apps/web/src/features/workspace/panels/approval-popover.tsx`: `approval-pin` buttons ("Approval needed: {operation} by {agent}", `data-id`) on agent blocks and resource ports, prominent per FR-023 (`--nx-status-attention` + approval icon, count badge when several pending on the same block/port, constant on-screen size ≥ 24 × 24 px at every zoom including the overview — rendered in a screen-space overlay or scaled by `1/zoom`, above blocks and edges); the popover renders the existing `ApprovalCard` (same masking, note, approve/reject via `useDecideApproval`); disabled while `stale`; `A` on a focused block opens it; assertive announcement "Approval needed: {Agent} wants to {operation} on {Resource}" on `approval.requested`
- [ ] T109 [US5] Return navigation for tasks opened from the canvas in `apps/web/src/features/executions/execution-page.tsx`: "Back to workspace" (T096) restores viewport and selection (FR-024)
- [ ] T110 [US5] Run `tests/e2e/redesign/live-work.spec.ts`, `tests/e2e/us2-live-monitor.spec.ts` and `us4-approvals.spec.ts` green

---

## Phase 9: User Story 9 — Open a machine or an agent right on the canvas (Priority: P2)

**Goal**: Machine panel with live screen, agents' steps, take control/hand back and logs; agent card with access, current/recent tasks and give-a-task followed live; canvas stays put.

**Independent Test**: With an agent connected to a running machine, give a task from the card, open the machine and watch it live, take control, run a command in the desktop terminal, hand back, close the panel — canvas unchanged.

### Tests for User Story 9

- [ ] T111 [P] [US9] Write `tests/e2e/redesign/machine-panel.spec.ts` (quickstart R9): block facts (agent name/model/effort/status; machine OS/CPU/memory/resources); agent card "Give a task" ⇒ task live on the agent block and in the card; open the machine in 1 action ⇒ `live-view` or `screenshot-fallback`, "{Agent} is using Screen: …" steps, "Open live monitor"; take control ⇒ hand back ⇒ agent continues; a pending approval is decided once from the machine panel's "Waiting for you" list and once from the agent card's (same masking as `/approvals`); close ⇒ viewport and selection unchanged; reload with `?open=env:<id>` reopens; stopping the machine with the panel open ⇒ "Stopped" + Start; SC-013 action counts

### Implementation for User Story 9

- [ ] T112 [US9] Add a Screen tab to `apps/web/src/features/workspace/side/machine-panel.tsx`: reuse `LiveView` (`POST /environments/:id/stream/session {mode:"view"}`, screenshot fallback) and `TakeControlBar` (take / hand back; the user's terminal is the desktop's own terminal app); only the open panel holds a stream (one at a time); stopped/failed ⇒ state + reason + Start instead of an empty screen; machine stops while open ⇒ stream ends with a clear message
- [ ] T113 [US9] Add an Activity tab to `machine-panel.tsx`: which agents use which resource now (detail `activeExecutions` + execution `activeResourceId`), the last ~5 steps of each active execution from the `execution:<id>` topic rendered in plain language with `describeEvent` from `apps/web/src/features/executions/timeline.tsx`, a "Waiting for you" list of the pending approvals on this machine's resources rendered with the existing `ApprovalCard` (approve / reject with note; disabled while `stale`), and "Open live monitor"
- [ ] T114 [P] [US9] Add a Logs tab to `machine-panel.tsx` reusing `apps/web/src/features/environments/logs.tsx`
- [ ] T115 [US9] Show "You are in control" with a hand-back action on the machine block in `apps/web/src/features/workspace/nodes/environment-node.tsx` while the user holds control (`resource.control_changed`), also after the panel closes or the user leaves the canvas
- [ ] T116 [P] [US9] Static screenshot thumbnail on running machine blocks in `apps/web/src/features/workspace/nodes/machine-thumbnail.tsx`, refreshed at most every 30 s via `GET /environments/:id/screenshot` only while that machine's panel is closed and the block is in view
- [ ] T117 [US9] Add an `agentId` filter to `useExecutions` in `apps/web/src/features/executions/api.ts` (query key includes the filter; existing callers unchanged)
- [ ] T118 [US9] Complete `apps/web/src/features/workspace/side/agent-card.tsx`: name, model, effort, status + reasons, access summary (`useAgentAccess`: machines and resources), a "Waiting for you" section with the agent's pending approvals rendered with the existing `ApprovalCard` (approve / reject with note; disabled while `stale`), current and recent tasks (`GET /executions?agentId=`) with cancel / pause / resume, a newly given task followed live in the card and on the canvas, and a clearly labelled "Conversation — coming soon" area with no chat behavior (feature 003) (depends on T117)
- [ ] T119 [US9] Open machine/agent with `O` and the block "Open" button; `Esc` closes and returns focus to the block (keyboard part of US6) in `apps/web/src/features/workspace/canvas.tsx` and `side/side-panel.tsx`
- [ ] T120 [US9] Run `tests/e2e/redesign/machine-panel.spec.ts` and `tests/e2e/us2-live-monitor.spec.ts` green

---

## Phase 10: User Story 6 — Everything is possible without a mouse (Priority: P2)

**Goal**: Complete keyboard map, synchronized workspace outline, full announcer coverage, forced colors / 200 % zoom / reduced motion, axe-clean everywhere.

**Independent Test**: Keyboard only (and a screen reader): complete Stories 2–5 scenarios; axe on the canvas in both themes reports zero violations.

### Tests for User Story 6

- [ ] T121 [P] [US6] Write `tests/e2e/redesign/keyboard.spec.ts`: keyboard-only variants of R2–R5 — Tab order toolbar → blocks → edges → outline toggle, never trapped; arrows move a block 10 px (`Shift` 50 px) with announcement; `C` connect; edge `Delete` + `Enter` removes; `O` opens a panel; `A` opens an approval; `Ctrl/⌘+K`; `Shift+1`, `Shift+T`, `+` / `-` / `0`; `Shift+A`; `?` help (SC-004); `Backspace`/`Delete` on a focused block or line only opens its panel/confirmation and never removes anything by itself; shortcuts also work when keys are dispatched as on an ABNT2 layout (`event.code`/`event.key` pairs that differ from US, e.g. `Shift+Digit1` producing `!`, `?` produced by `IntlRo`)
- [ ] T122 [P] [US6] Write `tests/e2e/redesign/a11y-sweep.spec.ts`: axe zero violations on every route in light and dark, at 200 % text zoom, with `forcedColors: "active"` and with `reducedMotion: "reduce"`; nothing overlaps or disappears at 200 % (SC-005)
- [ ] T123 [P] [US6] Write `apps/web/tests/workspace/keymap.test.ts`: single-letter shortcuts are ignored when focus is in an input, textarea, select or contenteditable, and when Ctrl, Alt/AltGr or Meta is held; matching follows `contracts/canvas-interactions.md` §3 "Key matching" (letters by `event.key` case-insensitive; `+`/`-`/`0`/`?` by produced character incl. numpad; `Shift+1` by `event.code === "Digit1"`; `Ctrl/⌘+K` and `Ctrl/⌘+Shift+O` by `event.code`) with US and ABNT2 event fixtures; every shortcut has a pointer/menu equivalent listed in the help data

### Implementation for User Story 6

- [ ] T124 [US6] Implement `apps/web/src/features/workspace/keymap.ts` (+ `use-canvas-keys` hook): the full map of `contracts/canvas-interactions.md` §3 with its layout-independent "Key matching" rules (to pass T123); arrow moves announced via React Flow `ariaLiveMessage`; `Enter` moves focus into a block's controls/ports and `Esc` returns
- [ ] T125 [US6] Implement `apps/web/src/features/workspace/outline.tsx` (`data-testid="workspace-outline"`, WAI-ARIA `tree` "Workspace outline"): blocks → ports → connections → pending approvals (→ annotations once US8 lands) with every action (open, connect, change/remove access, lifecycle, approve/reject, delete), toggled with `Ctrl/⌘+Shift+O` and a toolbar button, always in sync with the canvas
- [ ] T126 [P] [US6] Implement `apps/web/src/features/workspace/keyboard-help.tsx` (`?`): dialog listing every shortcut and its pointer/menu equivalent
- [ ] T127 [US6] Add forced-colors and zoom styles for blocks, ports, edges, pins and focus rings (`CanvasText`, `Highlight`, `LinkText`) in `apps/web/src/features/workspace/canvas.css`; at 200 % text zoom text wraps inside blocks without overlap
- [ ] T128 [US6] Audit announcer coverage against `contracts/canvas-interactions.md` §4 (every row emitted, throttled; approvals assertive) across `apps/web/src/features/workspace/**` and fix gaps
- [ ] T129 [US6] Run `tests/e2e/redesign/keyboard.spec.ts` and `a11y-sweep.spec.ts` green

---

## Phase 11: User Story 7 — Personality that delights without getting in the way (Priority: P3)

**Goal**: Piixpal sprites and Stick It Up stickers in the four allowed slots only, togglable, reduced-motion aware, lazy, within budget.

**Independent Test**: Empty states, first-run, a wait and a success moment show characters; none overlaps information or blocks clicks; off removes them everywhere; reduced motion makes them still.

- [ ] T130 [US7] Spike SP-1: inspect Piixpal's official skill source (`skills/piixpal-pal` in `github.com/diiviikk5/Piixpal`) and shadcn registry items before installing anything; try in order (1) registry items copied into `apps/web/src/shared/personality/piixpal/`, (2) `piixpal/core` + `piixpal/c/NAME` loaded as classic scripts from Vite-emitted asset URLs, (3) lazy `import("piixpal/min")` in its own chunk; never the CDN tag; record the chosen path, measured sizes and reasons in `docs/frontend-integrations.md` and as an addendum to `docs/adr/0008-canvas-workspace-and-identity.md` (also whether the `piixpal-pal` skill is installed under `.claude/skills/`)
- [ ] T131 [US7] Add `piixpal` 0.4.0 and `stick-it-up` 0.4.0 (exact) to `apps/web/package.json` after re-checking license and owner; register rows in `docs/frontend-integrations.md` (MIT, official source, purpose; "agent skill + shadcn registry" / "no integration available") (FR-033)

### Tests for User Story 7

- [ ] T132 [P] [US7] Write `apps/web/tests/personality/gating.test.tsx`: stored `nexus.personality` that is not valid JSON or fails `PersonalitySchema` (e.g. `{"enabled":"yes"}`) ⇒ default `{ enabled: true }` without throwing; toggle off ⇒ slots render `null` and reserve no space; `forced-colors: active` ⇒ `null`; reduced motion ⇒ sprites `still`, no `peel`, celebration without motion; asset/script load failure ⇒ `null`; all personality DOM is `aria-hidden="true"` with `pointer-events: none` (except the decorative poke target, outside the tab order)
- [ ] T133 [P] [US7] Create `apps/web/scripts/check-personality-bundle.mjs` and run it from the `build` script in `apps/web/package.json`: fails if the build output contains sticker components outside the allowlist in `catalog.ts` or the personality chunk exceeds 150 KB gzip
- [ ] T134 [P] [US7] Write `tests/e2e/redesign/personality.spec.ts` (quickstart R7, SC-009): characters on empty `/agents`, the empty canvas, a creation wait and a finished task; none on `/approvals`, the live monitor, the timeline, canvas blocks/edges/panels; personality off ⇒ no personality DOM anywhere and no layout shift; `reducedMotion: "reduce"` ⇒ still; personality chunk blocked via `page.route` ⇒ plain empty states with no holes or errors

### Implementation for User Story 7

- [ ] T135 [P] [US7] Create `apps/web/src/shared/personality/catalog.ts` (allowlist of sprites and stickers; pixel mascots Nori, Pip, Kuro, Mochi preferred; no stickers referencing third-party IP) and `apps/web/src/shared/personality/stickers.ts` (named imports only, never `Sticker`/`StickerName`; rendered `aria-hidden="true"`; `peel` only when motion is allowed)
- [ ] T136 [P] [US7] Create the Piixpal loader in `apps/web/src/shared/personality/piixpal/` per the SP-1 outcome: own lazy chunk fetched only when personality is enabled and a slot mounts; no network beyond the app's origin; `piix-sprite` contained boxes, at most one perched `piix-pal` per non-operational screen
- [ ] T137 [US7] Create `apps/web/src/shared/personality/provider.tsx` (`PersonalityProvider`: `localStorage["nexus.personality"]` = `{ "enabled": boolean }` read inside `try/catch` and validated with `PersonalitySchema` from `contracts/workspace-storage.md` (invalid or unreadable ⇒ default `{ enabled: true }`), default `true`; effective = enabled ∧ ¬`forced-colors: active`; tracks `prefers-reduced-motion`) and mount it in `apps/web/src/app/providers.tsx`
- [ ] T138 [US7] Create `apps/web/src/shared/personality/slots.tsx` (`EmptyCompanion variant`, `FirstRunGuideArt`, `WaitCompanion` shown only for waits > 600 ms) and `apps/web/src/shared/personality/celebrate.ts` (`celebrate(kind)`: sticker pop near the trigger, outside operational content, auto-dismiss ≤ 2.5 s, `pointer-events: none`, `aria-hidden`) (depends on T135, T136, T137)
- [ ] T139 [US7] Wire the slots: optional companion in `EmptyState` (`apps/web/src/shared/ui/states/index.tsx`; text stays outside the slot; headings such as "No environments yet" / "No providers yet" unchanged) used by list pages; `FirstRunGuideArt` in `apps/web/src/features/workspace/first-run.tsx`; `WaitCompanion` only in the post-submit waiting state of `apps/web/src/features/environments/create-dialog.tsx` ("Creating your machine…"), never next to form fields, labels or errors (`contracts/personality.md`); `celebrate()` on environment started, task completed, access granted, first agent created
- [ ] T140 [US7] Add the Settings → Appearance switch "Characters and stickers" with the description "Small pixel friends on empty pages and celebrations. They never cover your work." in `apps/web/src/features/settings/settings-page.tsx`; takes effect immediately on all screens (FR-032)
- [ ] T141 [US7] Run `tests/e2e/redesign/personality.spec.ts`, `pnpm --filter @nexus/web build` (bundle check) and `tests/e2e/us1-*.spec.ts` … `us5-*.spec.ts` green

---

## Phase 12: User Story 8 — Annotate the canvas like a whiteboard (Priority: P3)

**Goal**: Sticky notes, text, arrows, rectangles and labelled group areas — local, behind blocks, keyboard-operable, no freehand.

**Independent Test**: Add a note, a text label, an arrow and a group around three blocks; move the group (blocks follow); reload (all restored); deleting an annotation changes nothing in the system.

### Tests for User Story 8

- [ ] T142 [P] [US8] Write `apps/web/tests/workspace/groups.test.ts`: membership computed at group drag start (bounding box fully inside the group), moving a block out removes it, deleting a group leaves its blocks untouched, membership is never stored
- [ ] T143 [P] [US8] Write `tests/e2e/redesign/annotations.spec.ts` (quickstart R8, SC-012): note, text, arrow, rectangle and a group "Research team" around three blocks in under 1 minute; moving the group moves the blocks; dragging one out detaches it; reload restores everything; deleting the group keeps the blocks; `H` hides all; grants and approvals unchanged (compare `GET /grants?active=true` and `/approvals` before/after); keyboard `N`, typing, arrows, `Delete`; no freehand tool exists (FR-041)

### Implementation for User Story 8

- [ ] T144 [P] [US8] Create `apps/web/src/features/workspace/nodes/annotations/note.tsx`, `text.tsx`, `rect.tsx`, `arrow.tsx`, `group.tsx`: `NodeResizer` with the schema minimums (note 120×80, text `w` ≥ 40, rect 40×40, group 200×140), colors `paper | sun | mint | sky | rose | ink` via `--nx-annotation-*`, text rendered as React text nodes only (never HTML), long text wraps/scrolls inside its own box, arrows in ink color with free endpoints and no label (never confusable with a connection), accessible names that include the note text
- [ ] T145 [US8] Register the annotation kinds in `apps/web/src/features/workspace/registry.ts` and render them on the annotation layer below edges and blocks in `apps/web/src/features/workspace/canvas.tsx`; persist through arrangement-store (`annotations` with `z` order) (FR-039)
- [ ] T146 [US8] Implement `apps/web/src/features/workspace/model/groups.ts` and group drag in `canvas.tsx`: compute contained blocks/annotations on drag start and move them with the group; deleting a group leaves its contents (FR-038)
- [ ] T147 [US8] Add annotation tools to `apps/web/src/features/workspace/toolbar.tsx` and create-menu entries, `N` (note at viewport center, editing starts) and `H` (toggle `annotationsHidden`); keyboard create / edit / move / resize / delete; annotations listed in `outline.tsx`
- [ ] T148 [US8] Run `tests/e2e/redesign/annotations.spec.ts` green

---

## Phase 13: Polish & Cross-Cutting Concerns

**Purpose**: Performance, inventory, usability protocol, budgets, cleanup and the full validation run

- [ ] T149 [P] Create the perf fixture `tests/perf/fixtures/workspace-fixture.ts` (100 blocks / 200 connections, and the 3-agent / 2-environment profile) and `tests/perf/playwright.config.ts` (web dev server only; every API response fulfilled through `page.route`; `testDir` `tests/perf`)
- [ ] T150 Write `tests/perf/canvas-perf.spec.ts`: frame times from `requestAnimationFrame` deltas plus a `long-animation-frame` observer during scripted drag, pan and zoom ⇒ p95 ≤ 20 ms and no frame > 100 ms (SC-007); time to an interactive canvas ≤ 2 s with the small profile (SC-011); update the perf command in `specs/002-nexus-visual-redesign/quickstart.md` §3 to the new config (depends on T149)
- [ ] T151 Write `tests/e2e/redesign/inventory.spec.ts`: walk every row of `contracts/canvas-inventory.md` from the canvas without visiting a list page (SC-015; the "Audit trail" row asserts the reserved entry is hidden while no route exists), plus — after `resetPlatform` (T008) — the canvas-only journey from no model connection to an approved, watched task in under 5 minutes (SC-014)
- [ ] T152 [P] Create `specs/002-nexus-visual-redesign/checklists/usability.md` for the 8-person protocol of quickstart §5 (task, timing sheet, the two debrief questions, pass rules for SC-001 and SC-002)
- [ ] T153 [P] Check budgets in the build output — fonts ≤ 250 KB woff2 (latin) in total, personality chunk ≤ 150 KB gzip — and record the measured values in `docs/frontend-integrations.md`
- [ ] T154 Remove dead code in `apps/web/src/app/router.tsx` (old `HomePage`) and migrate any remaining feature usages of the old token aliases in `apps/web/src/features/**` to the new role names (aliases themselves stay one release)
- [ ] T155 Update `docs/adr/0008-canvas-workspace-and-identity.md` and `docs/frontend-integrations.md` with final outcomes (SP-1 path, toast choice, any deviation from research)
- [ ] T156 Run the full `specs/002-nexus-visual-redesign/quickstart.md` validation: typecheck, lint, depcruise, unit, build (bundle check), `pnpm test:e2e` (us1–us5 unchanged), `pnpm test:e2e:redesign` (all `tests/e2e/redesign/*`), perf (`tests/perf/playwright.config.ts`), and manual scenarios R1–R10

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies
- **Foundational (Phase 2)**: depends on Setup (T002 packages, T005 verified HeroUI names) — BLOCKS all stories
- **US1 (Phase 3)**: after Foundational
- **US2 (Phase 4)**: after Foundational; T060 needs the US1 shell (T024) to keep nav/axe contracts
- **US3 (Phase 5)**: after US2 (canvas, nodes, data hooks)
- **US10 (Phase 6)**: after US3 (connect panel for drag-to-empty) and US2 (create menu, registry)
- **US4 (Phase 7)**: after US2; independent of US3/US10 except closing the machine panel (T102 touches `machine-panel.tsx` from T094)
- **US5 (Phase 8)**: after US2; edge `busy` state needs US3; "Back to workspace" from US10 (T096)
- **US9 (Phase 9)**: after US10 (side panel host T085, panel skeletons T094) and US5 (activity/in-use data)
- **US6 (Phase 10)**: after US2, US3, US5, US9 (it completes keyboard/outline over all their surfaces)
- **US7 (Phase 11)**: after US1 (`EmptyState`, settings page) and US2 (first-run)
- **US8 (Phase 12)**: after US2; outline listing (T147) after T125
- **Polish (Phase 13)**: after all stories in scope

### User Story Dependencies (completion order)

```text
Setup → Foundational → US1 ─┬─▶ US2 ─▶ US3 ─▶ US10 ─▶ US9 ─▶ US6
                            │         │       │
                            │         ├─▶ US4 ┘ (machine panel close)
                            │         ├─▶ US5 ──────────▶ US9
                            │         └─▶ US8
                            └─▶ US7 (needs US2 first-run too)
                                                         └──▶ Polish
```

### Within Each User Story

- Tests first (must fail), then pure model modules, then data hooks, then components, then wiring, then the story's E2E run
- Model files (`model/*.ts`) before the components that use them
- Each story ends with its E2E plus the unchanged us1–us5 specs that touch the same screens

### Parallel Opportunities

- Setup: T001, T003–T008 in parallel after T002
- Foundational: T010–T015, T017, T019, T020 in parallel; T016 after T013/T014; T018 after T017; T021/T022 after T019/T020
- US1: T025–T034 all touch different files and run in parallel after T024
- US2: tests T037–T042 together; T043, T045, T046, T047 together; T053, T054, T055, T058, T059 together
- US3: tests T062–T066 together; T069–T071 together
- US10: T083, T084, T087, T089, T090, T095, T096 together
- After US2 lands: US4, US8 and the US7 preparation (T130–T136) can proceed alongside US3/US10 if staffed

---

## Parallel Example: User Story 2

```bash
# Tests first (all different files):
Task: "T037 arrangement-schema.test.ts"   Task: "T038 arrangement-store.test.ts"
Task: "T039 graph.test.ts"                Task: "T040 layout-placement.test.ts"
Task: "T041 describe.test.ts"             Task: "T042 tests/e2e/redesign/canvas.spec.ts"

# Pure model modules together:
Task: "T043 model/arrangement-schema.ts"  Task: "T045 model/graph.ts"
Task: "T046 model/describe.ts"            Task: "T047 model/layout.ts + model/placement.ts"

# Independent UI pieces together:
Task: "T053 toolbar.tsx"   Task: "T054 shared/ui/command-palette.tsx"
Task: "T055 extract create/agent dialogs"   Task: "T058 first-run.tsx"   Task: "T059 stale-bar.tsx"
```

## Parallel Example: User Story 1

```bash
# After the shell (T024), every screen restyle in parallel:
Task: "T028 agents"  Task: "T029 executions + monitor"  Task: "T030 environments"
Task: "T031 resources"  Task: "T032 approvals"  Task: "T033 permissions"  Task: "T034 providers"
```

## Parallel Example: User Story 3

```bash
Task: "T062 bundles.test.ts"  Task: "T063 connection-rules.test.ts"  Task: "T064 machine-grant-plan.test.ts"
Task: "T069 model/bundles.ts"  Task: "T070 model/connection-rules.ts"  Task: "T071 model/machine-grant-plan.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1)

1. Phase 1 Setup → Phase 2 Foundational
2. Phase 3 US1 → **STOP and VALIDATE**: identity.spec.ts + us1–us5 unchanged, axe clean in both themes
3. Ship: every screen has the new identity (directly answers "horrível e sem personalidade")

### Canvas MVP (P1 complete)

1. US2 → validate canvas.spec.ts (arrangement, live, create, search)
2. US3 → validate connections + machine-connections (headline interaction, keyboard connect included)
3. US10 → validate quick-create.spec.ts (canvas-first)
4. Ship: canvas is the main screen for building NEXUS

### Incremental Delivery (P2 → P3)

1. US4 (machine controls on blocks) → US5 (activity + approvals on canvas) → US9 (machine panel, agent card) → US6 (keyboard/outline/a11y completion)
2. US7 (personality, SP-1 spike first) → US8 (annotations)
3. Polish: perf, inventory (SC-014/SC-015), usability protocol, budgets, full quickstart run
4. Every increment keeps us1–us5 E2E green; feature 001 US6+ resumes afterwards in the new identity; feature 003 (agent conversations) plugs into the reserved area of the agent card

---

## Notes

- [P] = different files, no dependency on an incomplete task; [USn] = traceability to spec stories
- Commit after each task or logical group; never edit `tests/e2e/us*.spec.ts`
- Verify each test fails before implementing; stop at any checkpoint to validate the story independently
- Any backend gap found during implementation is recorded in `contracts/backend-usage.md` and decided explicitly — never patched in the backend inside this feature (FR-034)
