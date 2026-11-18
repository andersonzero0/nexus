# Quickstart & Validation: NEXUS Visual Redesign and Canvas Workspace

**Feature**: `specs/002-nexus-visual-redesign` | **Plan**: [plan.md](./plan.md)

How to prove the feature works end to end. Contracts: [design tokens](./contracts/design-tokens.md),
[canvas interactions](./contracts/canvas-interactions.md), [backend usage](./contracts/backend-usage.md),
[storage](./contracts/workspace-storage.md), [personality](./contracts/personality.md). Entities:
[data-model.md](./data-model.md).

## 1. Prerequisites

Same as feature 001 (`specs/001-nexus-agent-os/quickstart.md` §1): Node 24, pnpm 10, Docker, the desktop
image built (`pnpm images:build`), `.env` with Postgres 55432 / Redis 56379, local model path (Ollama or the
scripted provider — no paid keys). No backend change is part of this feature.

## 2. Setup

```bash
pnpm install
pnpm --filter @nexus/contracts --filter @nexus/domain --filter @nexus/testkit build   # workspace deps are consumed from dist
pnpm infra:up && pnpm db:migrate && pnpm dev     # web on http://127.0.0.1:7700
```

## 3. Automated verification

```bash
pnpm --filter @nexus/web typecheck && pnpm --filter @nexus/web lint && pnpm depcruise
pnpm --filter @nexus/web test                    # unit: graph, rules, storage, placement, groups, tokens contrast, ws fan-out, personality gating
pnpm --filter @nexus/web build                   # includes personality bundle-size/allowlist check
pnpm test:e2e                                    # us1–us5 only, fresh DB, unchanged outcome (SC-008); config ignores redesign/**
pnpm test:e2e:redesign                           # redesign/* in a separate suite: own DB, data dir, Redis db and ports
npx playwright test --config tests/perf/playwright.config.ts   # SC-007, SC-011 (route-mocked; builds and serves the production web app, no control plane)
```

Expected: all green; axe reports zero violations on every route in light and dark, at 200 % zoom, and with
forced colors (SC-005); us1–us5 pass without selector changes (SC-008). The two E2E suites never share data,
so running one never breaks the other's empty-state assumptions.

## 4. Manual validation scenarios

### R1 — One identity everywhere (Story 1; FR-001..FR-007)
1. Visit sign-in, `/` (canvas), `/agents`, `/executions` and one execution's live monitor, `/environments`,
   `/resources`, `/approvals`, `/providers`, `/settings` — in light, then dark.
2. **Expect**: Bricolage Grotesque headings, Geist UI text, Geist Mono for ids/logs; Lucide icons only; the
   same buttons, dialogs, chips, status marks everywhere; no HeroUI default look left.
3. Clear `nexus.theme`, set the OS to dark, reload ⇒ dark; switch to light in the shell ⇒ remembered after reload.
4. Every status shows icon + label (check with a grayscale filter: still distinguishable).
5. Repeat 001 V1–V5 flows from the list pages ⇒ same outcomes.

### R2 — Canvas basics (Story 2; FR-008..FR-014; SC-010, SC-011)
1. Fresh browser profile, empty workspace ⇒ first-run guide with a character invites "Create your first agent".
2. Create an agent and an environment from the canvas "New" menu ⇒ blocks appear without overlap; both are
   listed on `/agents` and `/environments`.
3. Drag blocks, pan, zoom; reload ⇒ identical arrangement and viewport.
4. In another tab, create a second agent on `/agents` ⇒ it appears on the canvas within 2 s, not overlapping.
   Repeat from a **different browser** (no shared `BroadcastChannel`; the 2 s poll path) ⇒ also within 2 s.
5. `Ctrl/⌘+K`, type the agent name ⇒ viewport centers and highlights it. "Fit everything", "Tidy up" work.
6. Open NEXUS in a different browser ⇒ automatic, non-overlapping layout (never blank).

### R3 — Draw a line to grant / remove (Story 3; FR-015..FR-019; SC-003)
1. Drag from the agent's handle to the environment's **Desktop** port ⇒ connect panel lists the desktop
   capabilities with defaults and approval markers; choose "See the screen" + "Use mouse and keyboard" ⇒
   Confirm. A labelled line appears; `/agents` access view shows the same grant.
2. Run a task that uses the desktop; while it runs, click the line ⇒ "Remove access" ⇒ the task's next desktop
   action is refused and its timeline shows the revocation; the line is gone; Undo is offered for 8 s.
3. Try to connect an agent without a browser tool to a Browser port ⇒ refused with "has no browser tool…";
   nothing is created (check `/grants` via the access view).
4. With the panel open, create the same grant from another tab ⇒ the panel says it already exists.

5. Drag from the agent onto the **machine block itself** ⇒ the panel lists screen, browser, terminal and files
   with grouped capabilities; pick screen + browser ⇒ Confirm ⇒ one line agent→machine labelled
   "Screen: … · Browser: …"; the access view shows two grants. Click the line ⇒ change the browser part, then
   "Remove all access" ⇒ both grants revoked; Undo restores them. (≤ 3 actions to grant, SC-013.)

### R4 — Environment from its block (Story 4; FR-020, FR-021)
1. Watch an environment block go creating → running with CPU/memory (or "unavailable", never 0).
2. With a task waiting for approval on it, press Stop on the block ⇒ the existing confirmation lists the task;
   Cancel ⇒ nothing happens; Confirm ⇒ stops. Start again.
3. Delete it ⇒ dialog says which agents lose access; the block, its ports and every line to them disappear;
   agent blocks stay.
4. Force a failure (e.g. too much memory) ⇒ reason readable on the block.

### R5 — Work and approvals on the canvas (Story 5; FR-022..FR-024)
1. Start a task needing approval (e.g. `browser.download`) ⇒ within 2 s a prominent approval pin appears on the
   agent block and the resource port; the agent block shows its activity; the port is marked in use.
2. Approve from the pin (same masked params as `/approvals`) ⇒ task resumes; activity ends; marks clear.
3. Click the agent's activity ⇒ live monitor; "Back to workspace" ⇒ same viewport as before.
4. Stop the control plane briefly ⇒ "Out of date — reconnecting" bar, approve/reject disabled; restart ⇒ bar
   clears after refresh.

### R9 — Open a machine or an agent (Story 9; FR-042..FR-047; SC-013)
1. Agent block shows name, model, effort, status; machine block shows OS, CPU/memory configured and in use,
   and its resources.
2. Open the agent ⇒ card with access, tasks; "Give a task" (something that uses the desktop) ⇒ the task shows
   live on the agent block.
3. Open the machine (1 action) ⇒ side panel with the live screen showing the agent acting, plus "{Agent} is
   using Screen: clicking…" steps; "Open live monitor" works.
4. Take control ⇒ open the desktop's terminal, run `uname -a` ⇒ hand back ⇒ the agent continues.
5. Close the panel ⇒ canvas position and selection unchanged. Reload with `?open=env:<id>` ⇒ panel reopens.
6. Stop the machine with its panel open ⇒ panel shows "Stopped" and a Start button.

### R10 — Everything from the canvas (Story 10; FR-048..FR-053; SC-014, SC-015)
1. Fresh install, no model connection. On the canvas only: `+` → Agent ⇒ inline "Connect a model" (Ollama URL
   prefilled) ⇒ verify ⇒ agent created at the click spot.
2. Drag the agent's line into empty space ⇒ "New machine" ⇒ Create ⇒ machine block appears `creating` and the
   access panel is already open; choose screen + browser ⇒ the line appears once the machine is running.
3. Open the machine ⇒ Approvals tab ⇒ set "Download files" to ask for approval.
4. Agent card ⇒ give a task that downloads a file ⇒ approve from the pin ⇒ watch in the machine panel.
5. Confirm no list page was opened (SC-014, < 5 min). Settings, live monitor, history and audit open from the
   canvas and "Back to workspace" returns to the same view.
6. Run the inventory E2E: every row of [canvas-inventory.md](./contracts/canvas-inventory.md) passes (SC-015).

### R6 — Keyboard and screen reader (Story 6; FR-025..FR-029; SC-004)
1. Unplug the mouse. Tab into the canvas, move a block with arrows, `C` on an agent ⇒ choose a port ⇒ choose
   capabilities ⇒ Enter. Tab to the line ⇒ Delete ⇒ Enter removes it.
2. With Orca/NVDA: blocks, ports and lines are read as plain sentences; a new approval is announced; the
   outline (`Ctrl/⌘+Shift+O`) offers every action.
3. Enable reduced motion ⇒ no moving characters, no edge pulse; enable forced colors and 200 % text zoom ⇒
   nothing overlaps or disappears.

### R7 — Personality (Story 7; FR-030..FR-033; SC-009)
1. Visit empty `/agents`, the empty canvas, a creation wait, and finish a task ⇒ character / sticker / brief
   celebration. Visit `/approvals`, the live monitor and the timeline ⇒ **no** character (forbidden areas).
2. Settings → turn "Characters and stickers" off ⇒ none anywhere, no gaps or layout shift.
3. Block the personality chunk in devtools ⇒ plain empty states, no holes or errors.

### R8 — Annotations (Story 8; FR-037..FR-041; SC-012)
1. Add a sticky note, a text label, an arrow, a rectangle, and a group "Research team" around three blocks
   (under 1 minute).
2. Move the group ⇒ the three blocks move; drag one block out ⇒ moving the group no longer moves it.
3. Reload ⇒ all restored. Delete the group ⇒ blocks stay. `H` hides all annotations.
4. Confirm no audit record or grant changed (`/approvals`, access views unchanged).
5. Keyboard: `N` creates a note, type text, arrows move it, `Delete` removes it.

## 5. Usability protocol (SC-001, SC-002)

8 participants, fresh workspace, no help. Task: "Make an agent that can see and use a desktop." Record time to
first successful connection (target < 3 min for ≥ 80 %), then a 2-question debrief ("Describe this product's
look in three words"; "Would you call it generic?"). Pass: ≥ 7 describe a recognizable personality and pleasant
use; none says generic. Record results in `specs/002-nexus-visual-redesign/checklists/usability.md`.

## 6. Success-criteria checklist

| SC | How verified |
|---|---|
| SC-001, SC-002 | §5 protocol |
| SC-003 | R3 (counted actions) + E2E `redesign/connections.spec.ts` |
| SC-004 | E2E keyboard-only variants of R2–R5 |
| SC-005 | E2E axe sweep (both themes, 200 %, forced colors) |
| SC-006 | E2E timings: cross-tab create, approval pin, status change ≤ 2 s |
| SC-007 | `tests/perf/canvas-perf.spec.ts` (100 blocks / 200 connections) |
| SC-008 | us1–us5 E2E unchanged |
| SC-009 | E2E with `reducedMotion: "reduce"` and personality off: no personality DOM |
| SC-010, SC-012 | unit round-trip + E2E reload |
| SC-011 | perf spec time-to-interactive |
| SC-013 | R3.5 + R9 (counted actions) + E2E `redesign/machine-panel.spec.ts` |
| SC-014 | R10 + usability protocol variant (no list pages) |
| SC-015 | E2E `redesign/inventory.spec.ts` (walks canvas-inventory.md) |
