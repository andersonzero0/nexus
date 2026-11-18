# Implementation Plan: NEXUS Visual Redesign and Canvas Workspace

**Branch**: `002-nexus-visual-redesign` (spec directory; work continues on `master`) | **Date**: 2026-11-17 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/002-nexus-visual-redesign/spec.md`

## Summary

Give NEXUS one deliberate, minimalist identity with personality, and make an infinite canvas the main screen.
Frontend only (`apps/web`); no backend contract changes.

**Technical approach** (details in [research.md](./research.md)):
- **Identity**: one token file (primitives → semantic roles → HeroUI v3 variables) restyles every existing
  screen at once; three self-hosted OFL faces (Bricolage Grotesque display, Geist UI, Geist Mono) plus Geist
  Pixel for the wordmark only; Lucide as the single icon set through one re-export module; one `StatusMark`
  (icon + label) for every status; light/dark following the system and remembered.
- **Canvas**: React Flow (`@xyflow/react` 12.12.x, MIT) at `/`. Agents (name, model, effort) and machines
  (OS, CPU/memory configured and in use) are blocks; a machine's resources are focusable **ports** inside its
  block; standalone resources are blocks. All grants of one agent on one machine are **one bundled line** to
  the machine; standalone-resource grants are one line each. Dropping a line on a machine grants several of its
  resources at once (sequential `POST /grants` with compensation, all-or-nothing); dropping on a port grants
  that resource. Removal is the same `DELETE /grants/:id`, with Undo. Lifecycle, live activity, in-use marks
  and approval pins live on the blocks.
- **Canvas first** (user directive "tudo ali dentro"): an explicit inventory
  ([contracts/canvas-inventory.md](./contracts/canvas-inventory.md)) puts every management action on the canvas
  — quick create with defaults at the click spot, drag-a-line-into-empty-space to create and connect, a Models
  panel (providers, inline in agent creation), per-resource approval settings, a live status strip. Only
  sign-in, global settings, full live monitor, history/diagnosis and audit stay outside. A **block registry**
  reserves `integration` and `host` kinds so 001 US9/US8 land on the canvas without rework.
- **Operate from the canvas**: opening a machine shows a side panel with its live screen (existing stream +
  fallback), what each agent is doing on it, and the existing take-control (the user's terminal = the desktop's
  own terminal); opening an agent shows its card (details, access, tasks, give a task). Multi-message
  conversation with an agent needs backend and is **feature 003**; the card reserves its place.
- **Layout & persistence**: dagre for first layout and Tidy up, free-slot placement for new items;
  arrangement + annotations in `localStorage` (`nexus.workspace.v1`), Zod-validated.
- **Live data**: existing WS topics (`environments`, `resources`, `executions`, `approvals`) via a fixed
  `NexusWs` that fans out to multiple handlers per topic; recorded gaps (agents, grants, active resource) closed
  client-side with cache updates, `BroadcastChannel`, a 2 s visible-only poll and execution-detail refetch.
- **Accessibility**: React Flow keyboard/ARIA features + keyboard connect, plain-language labels, throttled
  announcer, and a synchronized workspace outline (tree) as the full non-pointer path.
- **Personality**: Piixpal sprites and Stick It Up stickers only in four slot types (empty, first-run, wait,
  celebration), never in operational views, lazy chunk, togglable, reduced-motion aware.
- **Annotations**: notes, text, arrows, rectangles, group areas on a lower layer; group membership computed
  spatially; purely local.

## Technical Context

**Language/Version**: TypeScript 5.9 (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), React 19.3, browser target ES2022.

**Primary Dependencies**: Existing: React 19, Vite 7, HeroUI v3 (`@heroui/react`/`@heroui/styles` 3.2.7) + Tailwind CSS 4.3, TanStack Router + Query, react-hook-form, Zod 4, `@nexus/contracts`. **New** (all verified 2026-11-17, see research): `@xyflow/react` 12.12.x (MIT), `@dagrejs/dagre` 3.1.x (MIT), `lucide-react` 1.74.x (ISC), `@fontsource-variable/bricolage-grotesque` / `geist` / `geist-mono` 5.3.0 and `@fontsource/geist-pixel` 5.3.0 (OFL-1.1), `piixpal` 0.4.0 (MIT), `stick-it-up` 0.4.0 (MIT).

**Storage**: No server storage changes. Browser `localStorage`: `nexus.workspace.v1` (arrangement + annotations), `nexus.personality`, existing `nexus.theme` — contract in [contracts/workspace-storage.md](./contracts/workspace-storage.md).

**Testing**: Vitest + Testing Library (jsdom) for unit; Playwright + `@axe-core/playwright` for E2E on the isolated stack — existing us1–us5 must pass unchanged (`pnpm test:e2e`, fresh DB, fixed order) and the new `tests/e2e/redesign/*` run as a **separate suite with its own DB/data dir/Redis db/ports** (`pnpm test:e2e:redesign`, `NEXUS_E2E_SUITE=redesign`) so neither suite sees the other's data; Playwright perf spec with route-mocked fixtures (own config in `tests/perf/`) for SC-007/SC-011; manual 8-person usability protocol for SC-001/002.

**Target Platform**: Current Chromium/Firefox on the same Linux workstation (loopback); desktop/laptop primary, phones view + basic actions.

**Project Type**: Web application — frontend-only change inside the existing monorepo (`apps/web`).

**Performance Goals**: Canvas drag/pan/zoom p95 frame ≤ 20 ms and no frame > 100 ms with 100 blocks / 200 connections (SC-007); first canvas view interactive ≤ 2 s with 3 agents / 2 environments (SC-011); external changes visible ≤ 2 s in ≥ 95 % (SC-006); personality lazy chunk ≤ 150 KB gzip, fonts ≤ 250 KB total woff2 (latin).

**Constraints**: No backend behavior/contract change (FR-034); no authoritative permission logic in the UI (FR-035); WCAG 2 AA in both themes, 200 % text zoom, forced colors (FR-028); reduced motion respected (FR-029); no runtime third-party network (fonts/icons/libraries bundled); no paid dependencies; existing routes, `data-testid`s and accessible names preserved (FR-007, SC-008).

**Scale/Scope**: Single local user; ~12 screens restyled; canvas sized for ≥ 100 blocks / 200 connections; one live stream at a time (side panel); 10 user stories, 53 FRs, 15 SCs. Feature 001 US6+ paused until this ships, then built in the new identity.

No `NEEDS CLARIFICATION` remains; all unknowns resolved in [research.md](./research.md) (R1–R14), with one implementation spike (SP-1, Piixpal per-item loading) that has pre-decided fallbacks.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

### Pre-research gate — PASS

| Principle / rule | Gate | Status |
|---|---|---|
| I. Security First (NON-NEGOTIABLE) | No new access paths; untrusted data validated; audit unchanged | PASS — frontend only; grants created/revoked through the same audited endpoints; persisted local JSON validated with Zod; user/agent strings rendered as text; personality libraries bundled locally (no CDN), reviewed, `aria-hidden`, no network |
| II. Agent Independence | Agents independent of environments | PASS — canvas shows agents as free blocks; connections are grants, not containment |
| III. Separation of Responsibilities | UI only shows/requests | PASS — no domain/permission logic moves into the UI; client pre-checks are UX-only and stricter |
| IV. Modular & Extensible | Adapters/contracts; replaceable libraries | PASS — icons via one re-export module, personality behind one module + lint/depcruise rule, canvas data isolated in one hook |
| V. Type Safety | Strict TS; schemas at boundaries | PASS — Zod for **every** browser-persisted value (`nexus.workspace.v1`, `nexus.workspace.selection` in `sessionStorage`, `nexus.personality`; `nexus.theme` keeps its literal check), the `open` URL search param and `BroadcastChannel` messages; existing contracts for REST/WS |
| VI. Reliability | WS not sole source; explicit failure handling | PASS — REST snapshot + WS; stale state shown and actions disabled while disconnected; storage failure handled; failed compensation reported truthfully |
| VII. Observability | Live, correlated monitoring; real-time updates over WebSocket | PASS (recorded interpretation) — all execution activity, environment/resource state and approvals reach the canvas over the existing WebSocket topics. Agent and grant **configuration** changes have no topic (G1): changes made in this browser update immediately (cache + `BroadcastChannel`); changes made from another browser are picked up by a 2 s visible-only poll. VII's real-time rule is read as governing agent activity and execution monitoring, not configuration lists; if that reading is rejected, the fix is a small backend feature adding `agents`/`grants` topics (the canvas isolates polling in `use-workspace-data.ts`, so the switch is local) |
| VIII. Human Control (NON-NEGOTIABLE) | Scoped grants; immediate revocation; platform enforcement | PASS — same grant semantics; no optimistic edges; revoke = `DELETE /grants/:id`; approvals use the same decision endpoints |
| IX. Frontend Experience | React+TS+Vite; REST/WS only; no authority in UI | PASS |
| X. Testing | Unit, integration, E2E incl. negative cases | PASS — refusal paths, revocation mid-task, stale approvals, storage corruption, a11y and perf are tested |
| Workflow | Vertical slice; ADRs; license checks; justified complexity | PASS — story order P1→P3; ADR-0008 records canvas + identity choices; licenses verified in research |
| Frontend design-system rules | Official sources, tokens, reduced motion, a11y, decorations never obscure info, dependency register | PASS — official sites/`llms.txt`/package contents consulted (R11, R14); token contract; personality contract; register rows in `docs/frontend-integrations.md` |

### Post-design re-check (after Phase 1) — PASS

| Principle | Design evidence |
|---|---|
| I / VIII | [backend-usage.md](./contracts/backend-usage.md): only existing endpoints; edges drawn only after `201`; whole-machine grants all-or-nothing with audited compensation, and a failed compensation is shown as "still active" (never "nothing changed"); revocation unchanged; React Flow built-in deletion disabled so a line never disappears without a confirmed `DELETE` ([canvas-interactions.md §3](./contracts/canvas-interactions.md)); take-control unchanged (control stream still requires the user lease); approvals disabled while stale ([data-model.md §2.6](./data-model.md)) |
| III / IX | Connection pre-checks documented as non-authoritative ([canvas-interactions.md §5](./contracts/canvas-interactions.md)); gaps G1/G2 solved in the client data hook, no backend change |
| V | Zod schemas: [workspace-storage.md](./contracts/workspace-storage.md) (`ArrangementSchema`, `SelectionSchema`, `PersonalitySchema`), `open` search param ([data-model.md §2.5c](./data-model.md)), BroadcastChannel message ([backend-usage.md](./contracts/backend-usage.md)) |
| VI / VII | Stale bar + refetch on reconnect; `NexusWs` fan-out with ref-counting fixes the "one handler per topic" defect |
| Visual consistency & a11y | [design-tokens.md](./contracts/design-tokens.md) contrast pairs unit-tested; keyboard map + announcements ([canvas-interactions.md](./contracts/canvas-interactions.md)); forced colors |
| Dependency governance | Each new package has purpose, license and source in research; `motion` and a second icon set explicitly rejected (no overlapping deps); sticker allowlist + bundle budget test |

## Project Structure

### Documentation (this feature)

```text
specs/002-nexus-visual-redesign/
├── plan.md              # This file
├── research.md          # Phase 0 (R1–R14)
├── data-model.md        # Phase 1
├── quickstart.md        # Phase 1
├── contracts/
│   ├── design-tokens.md
│   ├── canvas-inventory.md
│   ├── workspace-storage.md
│   ├── backend-usage.md
│   ├── canvas-interactions.md
│   └── personality.md
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
apps/web/
├── index.html                          # inline theme boot script (no flash)
├── src/
│   ├── app/
│   │   ├── router.tsx                  # "/" → WorkspacePage; all existing routes kept
│   │   ├── layout.tsx                  # new app shell: rail nav, wordmark, theme switch, connection state
│   │   └── providers.tsx               # + PersonalityProvider, Announcer, SyncChannel
│   ├── shared/
│   │   ├── theme/{tokens.css, fonts.css, index.ts}
│   │   ├── ui/
│   │   │   ├── icons.ts                # the only Lucide import site
│   │   │   ├── status-mark.tsx         # icon + label for every status (FR-006)
│   │   │   ├── status-vocabulary.ts
│   │   │   ├── page-layout, states/, dialog.tsx (restyled)
│   │   │   ├── command-palette.tsx
│   │   │   ├── back-to-workspace.tsx       # return link on pages outside the canvas
│   │   │   └── toast.tsx                   # only if HeroUI v3 offers no toast (Undo)
│   │   ├── a11y/announcer.tsx          # throttled live region
│   │   ├── sync/broadcast.ts           # BroadcastChannel invalidation (Zod)
│   │   ├── ws/client.ts                # multi-handler fan-out
│   │   └── personality/                # only importer of piixpal / stick-it-up
│   │       ├── provider.tsx, catalog.ts, stickers.ts, piixpal/, slots.tsx, celebrate.ts
│   └── features/
│       ├── workspace/                  # NEW: the canvas
│       │   ├── workspace-page.tsx, canvas.tsx, canvas.css, toolbar.tsx, status-strip.tsx, stale-bar.tsx,
│       │   │   outline.tsx, first-run.tsx, keymap.ts, keyboard-help.tsx
│       │   ├── registry.ts                 # block kinds (agent, environment "Machine", resource, annotations; integration/host reserved)
│       │   ├── create/{create-menu, quick-agent, quick-machine, quick-resource, quick-model}.tsx
│       │   ├── nodes/{agent-node, environment-node, resource-port, resource-node, machine-thumbnail}.tsx
│       │   ├── nodes/annotations/{note, text, rect, arrow, group}.tsx
│       │   ├── edges/connection-edge.tsx
│       │   ├── panels/{connect-panel, machine-sections, connection-panel, approval-popover, connect-combobox}.tsx
│       │   ├── side/{side-panel, machine-panel, agent-card, resource-panel, models-panel, approval-settings}.tsx   # reuse monitor LiveView/TakeControlBar, run-task, provider forms
│       │   ├── data/{use-workspace-data.ts, use-live-workspace.ts}
│       │   └── model/{graph.ts, bundles.ts, machine-grant-plan.ts, describe.ts, connection-rules.ts,
│       │              layout.ts, placement.ts, groups.ts, arrangement-schema.ts, arrangement-store.ts}
│       ├── permissions/grant-form.tsx  # extracted shared form (dialog + canvas panel)
│       ├── agents/dialogs.tsx          # extracted create/edit/disable/delete dialogs (page + canvas)
│       ├── environments/create-dialog.tsx   # extracted "New environment" dialog (page + canvas)
│       ├── providers/provider-forms.tsx     # extracted provider forms/rows (page + models panel)
│       ├── settings/settings-page.tsx  # moved out of app/router.tsx
│       └── agents/ environments/ executions/ monitor/ resources/ approvals/ providers/ settings/
│                                       # restyled in place; behavior unchanged
├── scripts/check-personality-bundle.mjs   # build-time allowlist + 150 KB gzip budget
└── tests/                              # unit (Vitest)
    ├── workspace/*.test.ts(x)
    ├── theme/contrast.test.ts
    ├── ws/fan-out.test.ts
    └── personality/*.test.tsx

tests/
├── e2e/env.ts, playwright.config.ts    # env.ts becomes suite-aware (NEXUS_E2E_SUITE); config ignores redesign/**
├── e2e/redesign/playwright.config.ts   # separate suite: own DB, data dir, Redis db, ports
├── e2e/redesign/helpers.ts             # sign-in, axe, seeders, resetPlatform()
├── e2e/redesign/{identity, canvas, connections, machine-connections, environments, live-work, machine-panel, quick-create, inventory, keyboard, personality, annotations, a11y-sweep}.spec.ts
├── e2e/us1..us5-*.spec.ts              # unchanged; must still pass
└── perf/{playwright.config.ts, fixtures/workspace-fixture.ts, canvas-perf.spec.ts}   # route-mocked 100/200 fixture

docs/
├── adr/0008-canvas-workspace-and-identity.md
├── design/references/                  # R1 screenshots (local record)
└── frontend-integrations.md            # + rows for every new dependency
```

**Structure Decision**: Frontend-only change in `apps/web`, organized by feature (`features/workspace` is the
new feature folder; shared identity in `shared/theme`, `shared/ui`, `shared/personality`). Repo-level E2E and
perf tests extend the existing `tests/e2e` and `tests/perf` suites. No backend package is touched; the only
shared-infrastructure change is the client-side `NexusWs` fan-out.

## Delivery order (input for /speckit-tasks)

1. **Foundation**: dependency register rows + ADR-0008; separate redesign E2E suite (own DB); tokens/fonts/
   icons/StatusMark; `NexusWs` fan-out; BroadcastChannel; announcer.
2. **US1 (P1)** restyle every screen (shell first, then page by page; us1–us5 E2E green after each).
3. **US2 (P1)** canvas blocks + registry + arrangement + live updates + search/fit/tidy + first-run, plus
   create/delete from the canvas with the existing dialogs (FR-011).
4. **US3 (P1)** connections: per-resource and whole-machine (bundles, compensation incl. failed
   compensation), panel, change, remove/undo, refusals — with **US6 keyboard parts for connections built in
   the same slice**, since a11y cannot trail the canvas.
5. **US10 (P1)** canvas first, after US3 because drag-to-empty needs the connect panel: quick create with
   defaults (agent with inline model, machine, resource), drag-to-empty create-and-connect, side-panel host,
   Models panel, machine panel and resource panel with Details + **Approvals settings**, agent card with
   **management** (edit, enable/disable, delete, memory, give a task), status strip, "Back to workspace",
   reserved `integration`/`host` kinds.
6. **US4 (P2)** machine controls on blocks. 7. **US5 (P2)** activity, in-use, approval pins (+ activity-line
   cancel/pause/resume), return navigation.
8. **US9 (P2)** adds the live parts to the US10 panels: machine Screen/Activity (agents' steps, pending
   approvals)/Logs tabs, take control, "You are in control", block thumbnail; agent card access summary,
   current/recent tasks, pending approvals, conversation placeholder.
9. **US6 (P2)** completion: full keyboard map, outline parity, announcer coverage, a11y sweep.
10. **US7 (P3)** personality (SP-1 spike first). 11. **US8 (P3)** annotations.
12. Perf spec, inventory E2E (closes US10: SC-014/SC-015), usability protocol, polish. Feature **003 (agent
    conversations)** is specified separately.

## Complexity Tracking

> No constitution violations. Two decisions worth recording because they add moving parts:

| Decision | Why needed | Simpler alternative rejected because |
|---|---|---|
| 2 s visible-only polling of `/agents` and `/grants` (gap G1) | No WS topic exists for agent/grant creation and FR-034 forbids backend changes in this feature | Backend topics would change contracts (out of scope); no sync at all fails FR-013/SC-006 for cross-browser changes |
| Client-side all-or-nothing for whole-machine grants (sequential `POST` + compensating `DELETE`) | No bulk grant endpoint; FR-043 demands nothing partial; FR-034 forbids backend changes | Partial grants with a warning violate FR-018/FR-043; a bulk endpoint changes the backend |
| Workspace outline (tree) in addition to the canvas | Complete, testable non-pointer and screen-reader path (FR-025/026, SC-004) | Canvas-only keyboard support cannot expose every relation linearly; relying on list pages alone fails FR-026 |
