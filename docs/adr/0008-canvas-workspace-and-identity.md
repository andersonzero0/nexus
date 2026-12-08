# ADR-0008: Canvas workspace and visual identity (spec 002)

- **Status**: Accepted (2026-11-17); the canvas as home and as the only way to grant access is superseded by ADR-0011 (2026-12-08). Identity, tokens and the grant rules still stand
- **Source**: `specs/002-nexus-visual-redesign` (research R1–R14, `contracts/`); constitution Principles I, III, IV, V, VII, VIII, IX

## Decision
Frontend only (`apps/web`); no backend contract or behavior changes (FR-034).

- **Canvas engine**: React Flow, `@xyflow/react` pinned to **12.12.1**. 13.0.x (published 2026-11-16/17) was one day old when
  adopted; revisit after the feature ships. React Flow is imported only inside `features/workspace` (ESLint rule).
- **Icons**: Lucide, one set, imported only by `src/shared/ui/icons.ts` (ESLint + dependency-cruiser `web-icons-single-site`).
- **Type**: Bricolage Grotesque (display), Geist (UI), Geist Mono (machine text), Geist Pixel for the wordmark only; self-hosted
  latin subsets via Fontsource (OFL-1.1).
- **Theme**: HeroUI v3 is kept and re-themed through one token file (`shared/theme/tokens.css`: primitives → roles → HeroUI variables).
  Contrast pairs are asserted by a unit test for both themes.
- **Arrangement is browser-local**: positions, viewport and annotations live in `localStorage["nexus.workspace.v1"]`, Zod-validated on read
  (invalid ⇒ discarded). No server data is ever stored there. Selection mirrors to `sessionStorage["nexus.workspace.selection"]`.
- **Connections are grants, never client state**: an agent-to-machine line is a *bundled connection* keyed `conn:<agentId>:env:<envId>`;
  an agent-to-standalone-resource line is `conn:<agentId>:res:<resourceId>`. The key is never a grant id (a PATCH returns a new id).
  Drawing a line creates grants with `POST /grants` (whole-machine: sequential posts with compensating `DELETE`, all-or-nothing; a
  failed compensation is reported truthfully). No optimistic edges, and React Flow's built-in deletion is disabled: a line or block
  disappears only when server data no longer contains it.
- **Gaps G1–G6** of `contracts/backend-usage.md` are closed client-side: no `agents`/`grants` WS topic ⇒ same-browser `BroadcastChannel`
  invalidation plus a 1 s visible-only poll isolated in `use-workspace-data.ts`; `NexusWs` becomes multi-handler per topic. If the
  polling reading of Principle VII is rejected, the fix is a small backend feature adding the topics (the switch is local).
- **Status strip vs 001 US7 dashboard**: the canvas status strip may supersede the 001 US7 dashboard; reconcile when 001 resumes.
- **Agent conversations** (multi-message chat) need backend work and are **feature 003**; the agent card reserves the place.
- Terminology: the UI says "Machine"; data identifiers keep `environment`.

## Alternatives rejected
Excalidraw (shapes, not operational React blocks), tldraw (license key/watermark), hand-built canvas (re-implements pan/zoom/a11y),
a second icon set or `motion` (overlapping dependencies), React Flow 13 (too new), server-side layout storage (out of scope, FR-034).


## Addendum (2026-11-18): outcomes of the implementation

- **SP-1 (Piixpal loader)**: path (3), lazy `import("piixpal/min")` in its own chunk (96.9 KB gzip), gated by `PersonalityProvider` (switch AND not
  forced-colors). Paths (1) and (2) were not attempted because (3) fits the budget. Stickers: four named imports in a separate 4.3 KB gzip chunk.
  Details and measurements: `docs/frontend-integrations.md`.
- **Toast**: the app's own small `ToastProvider` (Undo, 8 s) was kept; no toast library was added.
- **Backend gap G2** is wider than the plan assumed: `ExecutionDetail.activeResourceId` is always `null` in the 001 backend, so "in use" is derived
  from each live execution's `resource.acquired` / `resource.released` events plus its pending approvals (`model/activity.ts`).
- **Host capacity** is not exposed to the web, so quick machine presets (Small / Medium / Large) are clamped only to the template's limits; a machine
  the host cannot hold fails in place with the platform's reason and offers Edit and Delete.
- **Quick agent** assigns only read-only resource tools: the platform refuses a task while an assigned tool has no covering grant, and a new line
  pre-selects exactly the read-only capabilities.
- **Annotations** are canvas nodes with negative z (below lines and blocks), a group's members are computed at drag start and never stored.
- **Performance**: with 100 blocks / 200 connections the production build holds p95 16.8 ms and a worst frame of ~67 ms while dragging, panning and
  zooming; the small profile is interactive in ~250 ms (`tests/perf/`, measured against the production build, not React's dev mode, which is several
  times slower). Three things mattered: no CSS variable changing on the canvas root per zoom tick (pins read the zoom themselves), node objects reused
  while their block and position are unchanged, and no hooks/dialogs in machine blocks until an action is chosen. Up to 150 items everything stays
  mounted (no mount bursts); above that only what is in view is rendered.
- **Inventory deviations** from the plan (documented in `contracts/canvas-inventory.md`): no per-port menu; manual-resource edit/delete and take
  control live in the machine panel.
