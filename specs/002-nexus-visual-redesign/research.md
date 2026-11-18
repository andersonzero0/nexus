# Research: NEXUS Visual Redesign and Canvas Workspace

**Feature**: `specs/002-nexus-visual-redesign` | **Date**: 2026-11-17 | **Plan**: [plan.md](./plan.md)

All Technical Context unknowns are resolved below. Each entry: **Decision**, **Rationale**, **Alternatives
considered**. Package facts (version, license, publish date) were read from the npm registry on 2026-11-17;
the Piixpal and Stick It Up facts were read from their official sites (`piixpal.dvkk.dev`, `stickitupx.com`,
both `llms.txt`) and from the published package contents. This file is the FR-036 record: the look, typeface,
icon and library choices with sources, written before implementation.

---

## R1 — Visual direction and references (FR-036, SC-001)

**Decision**: Direction **"Instrumented paper"**: a calm, warm-neutral working surface (paper in light theme,
graphite in dark), one signature accent, a precise grotesque type system, hairline borders instead of heavy
cards, monospace for anything machine-produced, and pixel characters as the only playful layer. Operational
color is reserved for status; decoration never borrows status colors.

References studied and the specific trait taken from each:

| Reference | Source | Trait borrowed |
|---|---|---|
| Linear | https://linear.app | Density without clutter; hairline separators; keyboard-first command menu (`⌘K`) |
| Vercel / v0 | https://v0.app, https://vercel.com/geist | Geist type family; neutral scale with one accent; restrained shadows |
| Raycast | https://www.raycast.com | Command palette as the universal "jump to"; crisp focus rings |
| Langflow | https://www.langflow.org | Node blocks with typed ports; connection drawn port-to-port; inline config next to the node |
| Excalidraw | https://excalidraw.com | Whiteboard feel: dot grid, sticky notes, hand-placed arrows, few colors, no chrome on the surface |
| n8n | https://n8n.io | Live execution state on canvas nodes and edges (activity pulse on the active edge) |
| Piixpal | https://piixpal.dvkk.dev | Pixel creatures as a personality layer that never carries information |
| Stick It Up | https://stickitupx.com | Die-cut sticker illustrations for empty states and celebrations |

**Rationale**: The complaint is "generic and personality-less". The constitution asks for professional and
technically sophisticated, *not* the generic AI-dashboard look (gradient blobs, glassmorphism, purple glow).
Personality is therefore carried by typography, one accent, and the pixel layer — not by decorating data.

**Alternatives considered**: Dark-only "hacker terminal" aesthetic (rejected: light theme must look intentional,
FR-003); glassmorphism/gradient AI look (rejected: the explicit anti-goal); heavy illustration everywhere
(rejected: FR-031, operational views stay clean).

**Implementation note**: the first implementation task captures one screenshot per reference into
`docs/design/references/` (local, not shipped) together with this table, so the record is kept with sources.

## R2 — Typefaces (FR-004)

**Decision**: Three faces, all SIL OFL 1.1, self-hosted through Fontsource (no runtime font service):

| Role | Face | Package (verified) | Use |
|---|---|---|---|
| Display | **Bricolage Grotesque** (variable, `opsz` + `wght`) | `@fontsource-variable/bricolage-grotesque` 5.3.0, OFL-1.1 | Page titles, block titles on the canvas, empty-state headlines, numbers in stat tiles |
| UI | **Geist** (variable) | `@fontsource-variable/geist` 5.3.0, OFL-1.1 | All body text, labels, controls, tables |
| Mono | **Geist Mono** (variable) | `@fontsource-variable/geist-mono` 5.3.0, OFL-1.1 | Ids, logs, timeline payloads, masked parameters, capability keys, kbd hints |
| Accent (wordmark only) | Geist Pixel | `@fontsource/geist-pixel` 5.3.0, OFL-1.1 | The NEXUS wordmark and personality captions only; never for information |

**Rationale**: Bricolage Grotesque has a quirky, optical-size-aware display cut that gives headings character
without hurting legibility; Geist is a highly legible UI grotesque designed for interfaces and pairs natively
with Geist Mono (same metrics family) — critical for logs and timelines. Geist Pixel ties the wordmark to the
pixel-creature personality while staying in the same family. Variable fonts keep it to one file per face; only
the `latin` subset is imported (≈ 30–60 KB per face, woff2). The fallback stack keeps metrics close (system UI).

**Alternatives considered**: Inter (rejected: the "generic default" the user complained about; also current
token default); Space Grotesk (overused in AI products); Instrument Sans (good, but less distinct than Bricolage
at display sizes); Departure Mono as the mono face (charming, but tiring for long logs).

## R3 — Icon set (FR-005)

**Decision**: **Lucide** (`lucide-react` 1.74.x, ISC license — permissive, MIT-equivalent; published
2026-11-17, actively maintained). One stroke width (1.75) and size scale set through tokens. Icons are
imported by name only (tree-shaken) and re-exported from one module `shared/ui/icons.ts`, which is the single
place feature code takes icons from (lint rule bans direct `lucide-react` imports elsewhere).

**Rationale**: Largest coherent coverage for this product's vocabulary (agent, desktop, browser, terminal,
folder, plug, shield, play/stop/restart, approval, link/unlink), active maintenance, React components with
`aria-hidden` by default, consistent 24-grid geometry. A single re-export module makes swapping the set a
one-file change (constitution IV) and guarantees FR-005 "one coherent set".

**Alternatives considered**: Phosphor (`@phosphor-icons/react` 2.1.10, MIT; lovely weights but last published
2025-05 — weaker maintenance signal); Tabler (MIT, active, but visually closer to generic admin templates);
Pixelarticons (MIT, on-brand, but too coarse for 14–16 px status marks and incomplete coverage — and mixing two
sets would break FR-005).

## R4 — Canvas engine (FR-008..FR-013, FR-025/026, SC-007)

**Decision**: **React Flow** — `@xyflow/react` pinned to **12.12.x** (MIT; 12.12.1 published 2026-11-02;
peer `react >= 18`, works with React 19.3). Verified in the published type definitions: `nodesFocusable`,
`edgesFocusable`, `disableKeyboardA11y`, `autoPanOnNodeFocus`, `ariaLiveMessage`, `ariaLabelConfig`
(node/edge a11y descriptions, controls, minimap, handle labels), `ariaRole` and `domAttributes` per node,
`connectOnClick`, `onlyRenderVisibleElements`, `elevateEdgesOnSelect`, `zIndexMode`, plus built-ins
`MiniMap`, `Controls`, `Background` (dot grid), `NodeResizer`, `useOnViewportChange`, `fitView`.

**Rationale**: It is the engine behind Langflow-style node editors, renders blocks as ordinary React
components (so blocks reuse HeroUI controls, tokens and existing feature hooks), has first-class keyboard and
ARIA hooks needed for Story 6, and handles 100 nodes / 200 edges comfortably when node components are memoized.

**Alternatives considered**:
- `@xyflow/react` **13.0.x** — released 2026-11-16/17 (one day old). Rejected for now: too fresh to adopt
  under the constitution's maintenance check; revisit after the feature ships (ADR note).
- **Excalidraw** (`@excalidraw/excalidraw`, MIT) — a drawing app: elements are shapes, not React components;
  embedding live, interactive operational blocks is awkward and its core tool is freehand (FR-041 forbids it).
- **tldraw** — production use requires a license key and shows a watermark otherwise; not MIT-compatible for
  a local-first free product (memory: no paid dependencies).
- Hand-built SVG/canvas — highest cost and re-implements pan/zoom/a11y that React Flow already provides.

## R5 — Block model: what is a node

**Decision**:
- **Agent** → one block (`agent` node type) with one connection handle.
- **Environment** → one block (`environment` node type). Resources that belong to the environment (origin
  `environment`, and manual resources that follow it via `config.environmentId`) render **inside** it as
  **resource ports**: each port is a focusable sub-block with its own target handle, status, and in-use mark.
- **Standalone resource** (no environment: host resources in M3, unbound manual resources) → its own
  `resource` block with one handle.
- **Annotations** → node types `note`, `text`, `rect`, `arrow`, `group`, drawn on a lower z-layer.
- **Connection** → one edge per **(agent, target)** where target is a **machine** (environment) or a
  **standalone resource**. All active grants of one agent on the resources of one machine are drawn as **one
  bundled line** to the machine block (FR-044); grants on standalone resources are one line each. Edge keys:
  `conn:<agentId>:env:<envId>` and `conn:<agentId>:res:<resourceId>` (never the grant id, because
  `PATCH /grants/:id` returns a *new* grant id). Resource ports are drop targets that pre-focus the panel on
  that resource; a small per-port indicator shows which connected agents hold a grant on that exact resource.

**Rationale**: An environment exposes four resources; drawing each as a free block would quadruple clutter
and lose the "belongs to" relation; bundling the lines per machine keeps the canvas readable (one line per
agent–machine pair instead of up to four) and matches how the user thinks ("connect the agent to the machine"). Ports keep "delete environment ⇒ its resources and their connections
vanish" (FR-019, US4-AS4) structurally true, while each port remains a distinct, connectable, announced target.

**Alternatives considered**: React Flow sub-flows (`parentId`) for resources (rejected: relative positions,
resize churn, and resource positions the user never needs to move independently); one free block per resource
(rejected: clutter; the env/resource relation becomes a fake edge confusable with permissions).

## R6 — Layout, placement and tidy-up (FR-012, FR-013, SC-010)

**Decision**: **`@dagrejs/dagre`** 3.1.x (MIT, published 2026-10-24) for the automatic first layout and
"Tidy up" (left-to-right: agents → environments/standalone resources, edge-aware to reduce crossings). New
items arriving while the user works are placed by a small in-house **free-slot finder** (scan a grid near the
item's column, first rectangle that does not intersect any block bbox + margin), so existing blocks never move
unexpectedly. "Fit everything" uses React Flow `fitView`.

**Rationale**: dagre is small, MIT and edge-aware; running it only on demand avoids layout jumps. Free-slot
placement guarantees FR-013 "no overlap" without reflowing the user's arrangement.

**Alternatives considered**: `elkjs` (EPL-2.0 OR GPL-3.0 — not MIT-compatible; heavier); custom column layout
for everything (no crossing reduction for tidy-up).

## R7 — Arrangement persistence (FR-010, FR-039, SC-010, Assumption "browser-local")

**Decision**: `localStorage` key `nexus.workspace.v1`, one JSON document validated with a Zod schema on every
read ([contracts/workspace-storage.md](./contracts/workspace-storage.md)); writes debounced (300 ms) and
flushed on `pagehide`; schema `version` with forward migration; unreadable/invalid data ⇒ discarded with a
console warning and an automatic layout (never a blank canvas). Positions of items that no longer exist are
pruned on reconcile. Other tabs pick up changes through the `storage` event (applied when the user is not
mid-drag). Storage unavailable (private mode) ⇒ in-memory only, with a subtle "layout won't be remembered" note.

**Rationale**: Constitution V: persisted JSON is a boundary and needs runtime validation. The data is tiny
(100 blocks + annotations ≪ 100 KB), synchronous read gives a flicker-free first view (SC-011).

**Alternatives considered**: IndexedDB (async first read, more code, no benefit at this size); server
`/settings` (out of scope: FR-034 and the "platform settings are not extended" assumption).

## R8 — Live updates and the backend gaps (FR-009, FR-013, FR-016, FR-022..FR-024, SC-006)

The canvas reads only existing REST endpoints and WebSocket topics
([contracts/backend-usage.md](./contracts/backend-usage.md)). Inventory against what the canvas needs:

| Need | Existing channel | Gap? |
|---|---|---|
| Environment status/utilization/removal | WS `environments` (`environment.changed`, `environment.utilization`, `environment.removed`) + snapshot | none |
| Resource status, removal, control, `agentCount` | WS `resources` (`resource.changed`, `resource.removed`, `resource.control_changed`) + snapshot | none |
| Execution state/activity | WS `executions` (`execution.summary_changed`) + snapshot | **G2**: summary has no `activeResourceId` |
| Pending approvals | WS `approvals` (snapshot + requested/decided) | none |
| Agents created/changed/deleted elsewhere | none | **G1a** |
| Grants created/changed elsewhere | none (revocation publishes `resource.changed` with new `agentCount`) | **G1b** |

**Decisions**:
- **G1 (agents, grants)** — no backend change (FR-034). (1) Every mutation made by this app updates the query
  cache immediately and posts on a `BroadcastChannel("nexus.sync")`, so other tabs of the same browser refetch
  within ~100 ms. (2) While the canvas is visible, `/agents` and `/grants?active=true` refetch every **2 s**
  (TanStack Query `refetchInterval`, paused when the tab is hidden) as the backstop for changes made from
  another browser. Agent **details** (`GET /agents/:id`, needed for `modelSettings.effort`) are never polled:
  each is fetched once and refetched only when that agent's `updatedAt` in the polled summary changes (query
  key includes `updatedAt`), so the poll stays two requests per 2 s whatever the number of agents. (3) Any `resource.changed` whose `agentCount` differs from the cached one, and every WS
  reconnect, trigger an immediate grants refetch. Loopback, single user, two small JSON lists: negligible cost.
  Recorded as an explicit decision (spec assumption: gaps are listed and decided, not silently patched). A
  future backend `grants`/`agents` topic would replace the poll without UI changes.
- **G2 (resource in use)** — on `execution.summary_changed` for a non-terminal execution, refetch
  `GET /executions/:id` (debounced 250 ms; ≤ 3 concurrent executions by design) and use its
  `activeResourceId` and `pendingApprovals`. Terminal ⇒ clear the in-use mark.
- **WebSocket client fan-out** — `NexusWs` currently keeps **one handler per topic** (a known gap: a second
  subscriber clobbers the first). The canvas and the list pages both need `environments`, `resources`,
  `executions`, `approvals`. Decision: change `NexusWs.subscribe` to a per-topic **set of handlers** with
  reference counting (one server subscription per topic, unsubscribe when the last handler leaves). Frontend
  only; the wire protocol is unchanged. Covered by unit tests on the existing `client.ts` test seam.
- **Stale state** — while the WS is not `open`, the canvas shows an "Out of date — reconnecting" bar and
  disables approve/reject and connection editing; on reconnect it refetches all workspace queries before
  re-enabling (edge case "never show stale approvals as actionable").

**Rationale**: Meets SC-006 (≤ 2 s in ≥ 95 %) for every change source on a single-user local install, keeps
the backend untouched, and fixes a real client defect the canvas would otherwise trip over.

**Alternatives considered**: Adding `agents`/`grants` WS topics (violates FR-034 for this feature); polling
every list (wasteful where topics exist); subscribing to every `execution:<id>` topic for `resource.in_use`
(more sockets state for the same information the detail endpoint already gives).

## R9 — Connection rules and the inline panel (FR-015..FR-018, SC-003)

**Decision**: The inline panel is the existing grant form logic (`features/permissions/grant-model.ts`:
`capabilityRows`, `restrictionFieldsFor`, defaults, approval markers) extracted into a shared form component
used by both the access dialog and the canvas popover — one source of rules. Client-side **pre-checks** (never
authoritative, only stricter): (a) a duplicate pair already connected ⇒ open the existing connection instead;
(b) resource `status !== "available"` ⇒ refuse with reason; (c) agent has no tool for the resource type
(agent `toolKeys` × `GET /tools` `resourceType`) ⇒ refuse with "Add a {type} tool to {agent} first" and a link;
(d) zero capabilities ⇒ confirm disabled. The server remains the decision maker; its errors
(`VERSION_CONFLICT` duplicate from another tab, `RESOURCE_UNAVAILABLE`, validation) are mapped to plain
messages, and no edge is drawn until `POST /grants` returns `201` (no optimistic edges ⇒ nothing partial).

**Removal**: select the line → "Remove access" (2 actions, SC-003). No second confirmation on the canvas;
instead an **Undo** toast for 8 s re-creates the same grant (a new, audited grant). Revocation itself is the
same `DELETE /grants/:id` with the same immediate effect, events and audit (FR-017). The list pages keep their
two-step revoke button unchanged.

**Rationale**: Keeps the rules in one place (FR-015 "same rules, defaults, approval markers"), satisfies the
≤ 2-action removal target without weakening revocation semantics.

**Alternatives considered**: Keep the two-step confirm on the canvas (3 actions, fails SC-003); optimistic
edges (risk of a visible-but-not-granted line — unsafe under Principle VIII).

### R9b — Whole-machine connections (FR-043, FR-044, SC-013)

**Decision**: Dropping a line on a machine opens the same panel with one **section per resource** of the
machine (screen, browser, terminal, files…), each with the `capabilityRows` of that resource, defaults and
approval markers; sections start collapsed-but-summarized, with sensible defaults pre-selected only for
read-only capabilities. Confirm issues `POST /grants` **sequentially** per chosen resource. If any call fails,
the grants created in this attempt are withdrawn with `DELETE /grants/:id` (compensation), the panel stays
open and names the failing resource and reason, and no line is drawn (FR-043, "nothing partial").
Changing a bundle issues `PATCH`/`POST`/`DELETE` per resource diff; "Remove all access" revokes every grant
in the bundle (Undo re-creates them). Per-resource connect (drop on a port) uses the same panel focused on
that section.

**Rationale**: No bulk-grant endpoint exists and FR-034 forbids adding one; sequential calls + compensation
give the user an all-or-nothing outcome. The compensating revocations are audited like any revocation, which
keeps the audit trail truthful about what briefly existed.

**Alternatives considered**: New bulk endpoint (backend change, out of scope); creating grants in parallel
(harder to compensate deterministically); leaving partial grants with a warning (violates FR-018/FR-043).

## R10 — Keyboard and screen-reader model (FR-025, FR-026, Story 6, SC-004)

**Decision**:
- React Flow native: `nodesFocusable`, `edgesFocusable`, arrow keys move the selected block (announced via
  `ariaLiveMessage`), `autoPanOnNodeFocus`.
- Each block/port/edge gets an `ariaLabelConfig`/`aria-label` sentence built by one pure function
  (e.g. "Researcher can use Lab Desktop: see screen, use mouse and keyboard").
- **Keyboard connect**: on a focused agent block or resource port, `C` (or the block menu "Connect to…")
  opens a combobox of compatible targets → the same inline panel → confirm. `Delete`/`Backspace` on a focused
  edge opens its panel with "Remove access" focused (2 key actions).
- **Workspace outline**: a toggleable side panel (`Ctrl/⌘ + Shift + O`) presenting the same graph as a
  semantic tree (blocks → ports → connections → pending approvals) with all actions; it is the screen-reader
  primary path and is always in sync with the canvas.
- **Announcer**: one polite `aria-live` region with a throttled queue (≤ 1 message / 1.5 s, coalescing)
  for live changes; approvals use one assertive announcement each.
- Command palette `Ctrl/⌘ + K` for search-and-jump and create actions.

**Rationale**: A free-form surface cannot be made fully linear; pairing native canvas keyboard support with a
synchronized outline (WAI-ARIA tree pattern) gives a complete, testable non-pointer route.

**Alternatives considered**: Canvas-only keyboard (hard to make complete and testable for SR users); hiding
the canvas from AT and relying on list pages (fails FR-026: the canvas's information must be exposed).

## R10b — Machine panel and agent card (Story 9; FR-045..FR-047)

**Decision**: Opening a block (double-click, `Enter` → "Open", or the block's open button) shows a **side
panel** docked to the right of the canvas (resizable, `Esc` closes, focus returns to the block; canvas viewport
and selection untouched — FR-047). The open panel is reflected in the URL search param (`/?open=env:<id>`) so
back/forward and reload work.

- **Machine panel** reuses the live monitor building blocks: `LiveView` (Selkies view stream via
  `POST /environments/:id/stream/session {mode:"view"}`, screenshot fallback), `TakeControlBar`
  (`POST/DELETE /resources/:id/control`), the environment detail (`GET /environments/:id`:
  `activeExecutions`, `agentsWithAccess`, `utilization`), and per active execution the latest steps from the
  `execution:<id>` topic rendered with the existing timeline entry formatters (last ~5, plain language), plus
  "Open live monitor". Operating system comes from the environment template (`GET /environment-templates`:
  template `name` and manifest `image.base`). Using the machine's terminal = take control and use the desktop's
  terminal app (user decision, no web terminal). Stopped/failed machine ⇒ state + reason + Start.
- **Agent card**: `GET /agents/:id` (model, `modelSettings.effort`, status, reasons), `GET /agents/:id/access`,
  `GET /executions?agentId=…` (current + recent), "Give a task" (`POST /agents/:id/executions`, the existing
  run-task form) whose execution then shows live on the canvas and in the card. A reserved, clearly labelled
  "Conversation — coming soon" area marks where feature 003 (agent conversations, backend) will plug in; it
  carries no fake chat behavior.

**Rationale**: Every piece already exists in the monitor/environments/executions features; composing them in a
panel keeps the canvas as the single operating surface without backend work. Only one live stream is open at a
time (the panel's), so the canvas never starts streams for every machine (performance and SC-007).

**Alternatives considered**: Live thumbnails on every machine block (N concurrent streams — too heavy; a
static last screenshot is shown on the block instead, refreshed only when the panel is closed and the machine
is running, at most every 30 s via `GET /environments/:id/screenshot`); a dedicated web terminal (user chose
take-control; would need a new backend endpoint); a modal (hides the canvas, fails FR-047).

## R10c — Canvas first: quick create, drag-to-empty, models, approval settings, block registry (Story 10; FR-048..FR-053)

**Decision**:
- **Inventory as contract**: [contracts/canvas-inventory.md](./contracts/canvas-inventory.md) lists every
  management action, where it lives on the canvas and its endpoint; an E2E inventory spec walks it (SC-015).
  Only sign-in, global settings, full live monitor, history/diagnosis and audit stay outside.
- **Create menu** (`+` button, double-click empty canvas, `Ctrl/⌘+K` → "New …", or `Shift+A`): a small popover
  at the pointer with one entry per block kind from the **block registry**; each entry has a minimal form with
  defaults (table in the inventory contract). Forms are the existing feature forms in a "quick" mode (shared
  `react-hook-form` schemas), so rules stay identical to the list pages.
- **Drag to empty space**: React Flow `onConnectEnd` with no target ⇒ the create menu filtered to kinds
  compatible with the source (agent ⇒ machine, manual resource), placed at the drop point; after creation the
  connect panel opens for the new target (machine creation shows the block in `creating` state while the panel
  waits; grants can be chosen immediately and are submitted once the resources exist and are available — if the
  machine fails, nothing is granted and the block shows the reason).
- **Models panel**: providers managed in a side panel (reusing `features/providers` components); agent quick
  create shows an inline "Connect a model" step when no `valid` provider exists (Ollama URL prefilled — local,
  no paid key, per project memory).
- **Approval settings**: machine/resource panel tab "Approvals" lists the resource's capabilities with an "Asks
  for approval" switch and expiry, backed by resource-specific `approval-policies` (create/patch; "Reset"
  deletes the override). Same rules as the policies page.
- **Block registry** (`features/workspace/registry.ts`): each kind declares node component, create form,
  ports, connect compatibility, describe() and the queries it needs. Agent, environment (shown as "Machine"), resource, annotation kinds
  are registered now; `integration` and `host` are declared but **disabled** (`available: () => false`) until
  001 US9/US8 deliver their endpoints — then they register components without touching existing kinds (FR-053,
  constitution IV).
- **Status strip**: a slim top bar with live counts (running tasks, waiting approvals, machines up), each
  clickable to jump/filter on the canvas — covers the "at a glance" role of 001 US7 (to be reconciled).

**Rationale**: The user's directive "tudo ali dentro" becomes a testable inventory rather than an aspiration;
the registry keeps the canvas open to future block kinds without rewrites.

**Alternatives considered**: Keep creation on list pages and link to them (fails FR-048/049); a full-screen
wizard (hides the canvas; slower than in-place quick create); building integrations/host access now (backend
work owned by 001 US8/US9; FR-034).

## R11 — Personality libraries (FR-030..FR-033, Story 7)

**Piixpal** — verified at https://piixpal.dvkk.dev and `llms.txt`: npm `piixpal` 0.4.0, MIT, repo
`github.com/diiviikk5/Piixpal`; browser-only custom elements (`piix-pal`, `piix-sprite`, …), React wrapper
`piixpal/react`; official **agent skill** `npx piixpal-pal` (source `skills/piixpal-pal` in the repo); official
**shadcn registry** `https://piixpal.dvkk.dev/r/registry.json` (`npx shadcn@latest add https://piixpal.dvkk.dev/r/NAME.json`);
no MCP server. Package inspection: respects `prefers-reduced-motion` internally, decorative layers are
`aria-hidden`, pals never block clicks; the React wrapper dynamically imports the **full** bundle (~45 KB gz
per README, ~106 KB per site); per-item scripts `piixpal/c/NAME` (1–4 KB + 16 KB core) rely on
`document.currentScript`, i.e. classic-script loading.

**Decision (Piixpal)**: use **`piix-sprite`** (contained, bounded box, no page-roaming) for empty states,
first-run and waits; one perched **`piix-pal`** at most per non-operational screen (e.g. first-run headline).
Loading: **spike SP-1** (first personality task) tries, in order: (1) shadcn registry items copied into
`shared/personality/piixpal/` (per-item, reviewed source); (2) `piixpal/core` + `piixpal/c/NAME` loaded as
classic scripts from Vite-emitted asset URLs; (3) fallback: lazy `import("piixpal/min")` as its own chunk,
loaded only when personality is on and a slot is visible. Never the CDN tag. Inspect the `piixpal-pal` skill
source before deciding whether to install it under `.claude/skills/` (constitution AI-tooling steps 3–6).

**Stick It Up** — verified at https://stickitupx.com and `llms.txt`: npm `stick-it-up` 0.4.0, MIT
(© Samiran De), repo `github.com/Sam721166/stick-it-up`; no MCP/skill/registry; plain SVG downloads at
`stickitupx.com/stickers`. Package inspection: one 10.5 MB ESM file, `"sideEffects": false`, named per-sticker
components (`NoriCoffeeSticker`, `PipRocketSticker`, …) plus a dynamic `<Sticker name>` that references **all**
stickers; each SVG sets `role="img"` + an English `aria-label`; the `peel` hover tilt ignores reduced motion.

**Decision (Stick It Up)**: **named imports only**, each re-exported from `shared/personality/stickers.ts`
(lint bans `Sticker`/`StickerName` and direct imports elsewhere); a CI bundle check fails if the build contains
more sticker components than the allowlist or if the personality chunk exceeds **150 KB gz**. Rendered with
`aria-hidden="true"` (decorative), `peel` only when motion is allowed. If tree-shaking leaks (checked by the
bundle test), fall back to vendoring the chosen SVGs from `stickitupx.com/stickers` with the MIT notice.
Pixel mascots (Nori, Pip, Kuro, Mochi) are preferred to match Piixpal; no stickers that reference third-party
IP (e.g. `luffy-hat`, `japan-*` badges).

**Placement contract** ([contracts/personality.md](./contracts/personality.md)): allowed slots = empty states,
first-run guide, waits (> 600 ms), success celebration (auto-dismiss ≤ 2.5 s); forbidden = live monitor,
timeline, approvals content, canvas blocks/edges, form fields (a dialog may show a wait sprite only in its
post-submit waiting state). A `PersonalityProvider` gates all slots
on (user toggle) ∧ (not forced-colors); reduced motion ⇒ `still` sprites, no celebration motion. Off ⇒ slots
render nothing and reserve no space (FR-032). Asset load failure ⇒ slot renders nothing (edge case).

**Alternatives considered**: `motion` (14.x, MIT) for celebrations (rejected: CSS transitions suffice; avoids an
overlapping animation dependency per constitution); Amicro micro-interactions (not needed for this scope;
remains an approved reference).

## R12 — Theme and tokens on top of HeroUI v3 (FR-001..FR-003, FR-006, FR-028)

**Decision**: Keep HeroUI v3 (`@heroui/react` 3.2.7, installed) as the component system. Rewrite
`shared/theme/tokens.css` into the full NEXUS token set ([contracts/design-tokens.md](./contracts/design-tokens.md)):
primitive palette → semantic roles (`--nx-bg`, `--nx-surface-1..3`, `--nx-ink-1..3`, `--nx-line`,
`--nx-accent`, `--nx-status-*`, `--nx-canvas-*`) for light and dark, and **map those roles onto HeroUI's own
CSS variables** (`--background`, `--surface`, `--foreground`, `--muted`, `--accent`, `--accent-foreground`,
`--danger`, `--warning`, `--success`, …; exact variable names re-verified against the HeroUI v3 theming docs /
MCP at implementation, per the constitution's source-of-truth rule). Theme switching keeps the existing
`shared/theme/index.ts` contract (`system` default, stored preference). Status marks are one component
(`StatusMark`) = icon + label (+ color), used everywhere (FR-006). Contrast pairs are listed in the token
contract and asserted by a unit test (WCAG AA computed from the token values) and by axe in E2E.

**Rationale**: Re-theming HeroUI through its variables restyles every existing screen at once (FR-002), avoids a
second component system (constitution), and keeps accessible React Aria behavior.

**Alternatives considered**: Replace HeroUI with shadcn/Radix (duplicate system, large churn, breaks
FR-007 risk); Tailwind-only restyle per screen (no single source of truth).

## R13 — Testing strategy (Constitution X; SC-004, SC-005, SC-007, SC-008, SC-011)

**Decision**:
- **Unit (Vitest, jsdom)**: graph derivation (query data → nodes/edges), connection pre-checks, arrangement
  schema/migration/pruning, free-slot placement, group containment, a11y sentence builder, announcer
  throttle, token contrast table, `NexusWs` fan-out, personality gating.
- **E2E (Playwright + `@axe-core/playwright`)** against the isolated stack: one spec per story
  (`tests/e2e/redesign/*`), keyboard-only variants for Stories 2–5 (SC-004), axe on every route in both
  themes plus 200 % zoom and `forcedColors: "active"` emulation (SC-005), and the existing **us1–us5 specs
  must pass unchanged in outcome** (SC-008; selectors are kept — `data-testid`s and accessible names are part
  of the restyle contract). **Isolation**: us1–us5 assume a fresh database and run in a fixed order (us1
  expects "No providers yet", us2 "No environments yet"), so the redesign specs run as a **separate suite** with
  their own database, data dir, Redis db and ports (`NEXUS_E2E_SUITE=redesign`, own Playwright config, `pnpm
  test:e2e:redesign`); the existing config ignores `redesign/**`. Redesign specs that need an empty workspace
  reset it through the REST API in `beforeAll` (delete grants, agents, environments, manual resources,
  providers) instead of relying on file order.
- **Perf (Playwright)**: `tests/perf/canvas-perf.spec.ts` with API responses fulfilled from a 100-block /
  200-connection fixture via `page.route`; measures frame times during scripted drag, pan and zoom
  (`requestAnimationFrame` deltas + `long-animation-frame` observer) — pass = p95 frame ≤ 20 ms and no frame
  > 100 ms (SC-007); and time-to-interactive canvas ≤ 2 s with the 3-agent/2-env profile (SC-011).
- **Usability (SC-001, SC-002)**: an 8-person protocol in `quickstart.md`, run manually.

**Alternatives considered**: Visual regression snapshots (useful later; brittle while the identity is being
tuned — optional).

## R14 — AI tooling discovery for this feature (constitution "AI Tooling and Documentation Discovery")

| Resource | Official AI integration found | Decision |
|---|---|---|
| HeroUI v3 | MCP `@heroui/react-mcp` (already recorded in `docs/frontend-integrations.md`), `llms.txt` | Use for every component used in the redesign; verify theme variable names |
| React Flow | Docs at reactflow.dev (no official MCP verified) | Use docs + published `.d.ts` as source of truth |
| Piixpal | Agent skill `npx piixpal-pal`, shadcn registry, `llms.txt`/`llms-full.txt` | Inspect skill source before install; registry is the preferred per-item path (SP-1) |
| Stick It Up | `llms.txt`; no MCP/skill/registry | Docs + package types; record "no integration available" |
| Lucide, Fontsource, dagre | Docs only | Record "no integration available" |

All adoptions get a row in `docs/frontend-integrations.md` (the dependency register named by FR-033) with
version, license, purpose, and official source.
