# Contract: Canvas Interactions (pointer, keyboard, assistive technology)

**Route**: `/` (main screen = Workspace canvas). List pages keep their routes (FR-007, FR-027).
**Selectors**: every block, port, edge, panel and toolbar control carries a stable `data-testid` (below) and an
accessible name; E2E tests rely on both.

## 1. Surfaces

| Element | `data-testid` | Role / name |
|---|---|---|
| Canvas | `workspace-canvas` | `application`-free: React Flow pane with `aria-label="Workspace canvas"` and `aria-describedby` keyboard help |
| Agent block | `block-agent` (`data-id`) | focusable group, name = `describeBlock()` |
| Environment block | `block-environment` (`data-id`) | focusable group |
| Resource port | `port-resource` (`data-id`) | focusable button-like target, name e.g. "Lab Desktop — desktop, available, in use" |
| Standalone resource | `block-resource` (`data-id`) | focusable group |
| Connection | `edge-connection` (`data-agent`, `data-target-kind` = `environment`\|`resource`, `data-target`) | focusable, name "Researcher can use Lab Machine: screen (see, use mouse and keyboard)" |
| Machine panel | `machine-panel` (`data-id`) | `complementary` region "Machine: {name}" |
| Agent card | `agent-card` (`data-id`) | `complementary` region "Agent: {name}" |
| Resource panel (standalone resource) | `resource-panel` (`data-id`) | `complementary` region "Resource: {name}" |
| Models panel | `models-panel` | `complementary` region "Model connections" |
| Connect panel | `connect-panel` | `dialog` (non-modal popover), name "Give {agent} access to {resource}" |
| Connection panel | `connection-panel` | `dialog`, name "Access: {agent} → {resource}" |
| Approval pin | `approval-pin` (`data-id`) | button "Approval needed: {operation} by {agent}"; "prominent" (FR-023) means: `--nx-status-attention` fill + approval icon, a count badge when several are pending on the same block/port, drawn at a constant on-screen size of at least 24 × 24 px at every zoom level (including the overview), above blocks and edges |
| Toolbar | `canvas-toolbar` | `toolbar` "Canvas tools" |
| Outline | `workspace-outline` | `tree` "Workspace outline" |
| Stale bar | `workspace-stale` | `status` |
| First-run guide | `first-run` | region "Get started" |

## 2. Pointer

| Action | Gesture |
|---|---|
| Pan | drag empty canvas / space+drag / two-finger scroll |
| Zoom | ctrl/⌘+wheel, pinch, toolbar ± |
| Move block | drag block body |
| Connect | drag from an agent's handle to a machine block (whole machine), a resource port (that resource) or a standalone resource block (or reverse); drop ⇒ connect panel |
| Open machine / agent / standalone resource | double-click the block or its "Open" button ⇒ side panel (canvas stays) |
| Inspect/change/remove access | click a connection ⇒ connection panel |
| Block actions | block menu (⋯) and inline buttons (environment: start/stop/restart/edit/delete) |
| Approve/reject | click approval pin ⇒ approval card popover |
| Open task | click activity line on an agent block ⇒ `/executions/$id`; its menu (⋯) offers Cancel / Pause / Resume (same endpoints and confirmations as the live monitor) |
| Create | `+` control or double-click empty canvas ⇒ create menu at that spot (agent, machine, manual resource, model connection, note, text, arrow, rectangle, group; integration / this computer shown disabled "coming with integrations" until available) |
| Create and connect | drag an agent's line into empty space ⇒ create menu filtered to compatible kinds ⇒ after creation the connect panel opens |
| Models | toolbar "Models" ⇒ models panel |
| Multi-select | shift+click / drag-select with shift |

## 3. Keyboard (FR-025, SC-004)

| Keys | Effect |
|---|---|
| `Tab` / `Shift+Tab` | toolbar → blocks (reading order: left-to-right, top-to-bottom) → edges → outline toggle; never trapped |
| Arrow keys (block focused) | move selected block 10 px (`Shift` = 50 px); position announced |
| `Enter` on block | enter block: moves focus into its controls/ports; `Esc` returns to block |
| `C` on agent block, machine block or resource port | "Connect to…" combobox of compatible counterparts (machines listed as "{Machine} — all resources") ⇒ connect panel |
| `O` on agent or machine block | open its side panel; `Esc` closes it and returns focus to the block |
| `Enter` on edge | open connection panel |
| `Delete` / `Backspace` on edge | open connection panel with "Remove access" focused (then `Enter` = 2 key actions) |
| `Delete` on block | open the block's existing delete confirmation |
| `A` on block with pending approval | open its approval card |
| `Ctrl/⌘+K` | command palette: search-and-jump (centers + highlights block), create actions |
| `Ctrl/⌘+Shift+O` | toggle workspace outline |
| `Shift+1` | fit everything; `Shift+T` tidy up; `+`/`-` zoom; `0` reset zoom |
| `N` | new sticky note at viewport center (then typing edits it) |
| `Shift+A` | create menu at the focused block / viewport center |
| `H` | hide/show annotations |
| `Esc` | close panel/palette, cancel draft connection (nothing created) |
| `?` | keyboard help dialog |

Single-letter shortcuts are active only when focus is on the canvas (not in inputs) and are listed in the help
dialog; all have a pointer/menu equivalent.

**Key matching (layout-independent, e.g. ABNT2 and US keyboards):**
- Letter shortcuts (`C`, `O`, `A`, `N`, `H`, `Shift+A`, `Shift+T`) match `event.key` case-insensitively and only
  when Ctrl, Alt/AltGr and Meta are not pressed.
- Character shortcuts `+`, `-`, `0`, `?` match the produced character (`event.key`), whatever key combination
  produces it; the numpad `+`/`-`/`0` also work.
- `Shift+1` matches `event.code === "Digit1"` with `shiftKey` (the produced character differs between layouts).
- `Ctrl/⌘+K` and `Ctrl/⌘+Shift+O` match `event.code` (`KeyK`, `KeyO`) with the platform modifier.

**React Flow built-in deletion is disabled** (`deleteKeyCode={null}`; `remove` changes from `onNodesChange` /
`onEdgesChange` are ignored). A block or line never disappears because of a key press or a local change: it
disappears only when the server data no longer contains it (after a confirmed `DELETE`). `Delete`/`Backspace`
only open the panels described above.

## 4. Screen-reader announcements (FR-026)

One polite live region, throttled (≥ 1.5 s apart, coalesced: "3 changes: …"); approvals use assertive.

| Event | Message template |
|---|---|
| Connection created | "{Agent} can now use {Resource}: {capabilities}" |
| Connection changed | "{Agent}'s access to {Resource} changed: {capabilities}" |
| Connection removed | "{Agent} can no longer use {Resource}" |
| Whole-machine connect partly refused | "{Agent} was not given access to {Machine}: {resource} — {reason}. Nothing was changed." |
| Whole-machine connect refused and withdrawal failed | assertive: "{Agent} was not given access to {Machine}: {resource} — {reason}. {Agent} still has access to {kept resources}; remove it from the line." |
| Connection refused | "{reason}. {what to do}" |
| Block added/removed elsewhere | "{Kind} {name} added" / "{Kind} {name} removed" |
| Environment state | "{Env} is {state}" (+ reason when failed) |
| Task activity | "{Agent} started: {task}" / "{Agent} finished: {state}" (not every activity change) |
| Approval requested | assertive: "Approval needed: {Agent} wants to {operation} on {Resource}" |
| Out of date | "Workspace is out of date, reconnecting" / "Workspace is up to date" |

## 5. Refusal messages (FR-018, US3-AS4)

| Case | Message |
|---|---|
| Agent lacks a tool for the type | "{Agent} has no {type} tool. Add one in the agent's settings, then connect." (link) |
| Resource unavailable | "{Resource} is {status}. Start {Environment} first." |
| Already connected | opens the existing connection panel: "{Agent} already uses {Resource}. Change it here." |
| No capability selected | confirm disabled; hint "Choose at least one thing {Agent} may do." |
| Target disappeared mid-action | "{Resource} was removed. Nothing was changed." |
| Server refusal | server message mapped to plain text; panel stays open; nothing drawn |
| Withdrawal (compensation) failed | "Could not withdraw {Agent}'s access to {kept resources} ({reason}). It is still active — remove it from the line." Never "Nothing was changed"; the line for the grants that still exist is drawn from server data (truthful) |

## 6. Layering (FR-039, FR-031)

`annotation` < `edge` < `block` < `panel/popover` < `toast` — annotations can never cover blocks, ports,
connections or pins. No personality element is rendered inside the canvas pane except the first-run guide
when the workspace is empty.
