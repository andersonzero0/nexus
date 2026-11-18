# Data Model: NEXUS Visual Redesign and Canvas Workspace

**Feature**: `specs/002-nexus-visual-redesign` | **Date**: 2026-11-17 | **Plan**: [plan.md](./plan.md)

This feature adds **no server-side data**. Everything here is either (a) a **view model** derived on the client
from existing REST/WS data — never a source of truth — or (b) **browser-local state** persisted in
`localStorage` and validated on read ([contracts/workspace-storage.md](./contracts/workspace-storage.md)).
Server entities referenced (Agent, Environment, Resource, Grant, Execution, ApprovalRequest, Tool) keep the
schemas in `packages/contracts` and `specs/001-nexus-agent-os/data-model.md`.

**Terminology (one name per concept)**

| Concept | UI text (what the person reads) | Data identifier (kinds, keys, enum values, API) |
|---|---|---|
| A container machine created by NEXUS | "Machine" | `environment` (block and registry kind `environment`, key `env:<id>`, connection target kind `environment`, testid `block-environment`, API `/environments`). Names of **UI surfaces** may say "machine" (`machine-panel`, `quick-machine.tsx`, `machine-grant-plan.ts`) because they name what the person sees, never a data value |
| A model provider credential | "Model connection" | `provider` (API `/providers`) |
| An active grant (or a bundle of grants) drawn on the canvas | "Access" / "line" | `connection` (view model), `grant` (API `/grants`) |
| The canvas main screen | "Home" in the nav (kept for SC-008), "Workspace" elsewhere | route `/`, module `features/workspace` |

---

## 1. Browser-local state (persisted)

### 1.1 WorkspaceArrangement — key `nexus.workspace.v1`

| Field | Type | Rules |
|---|---|---|
| `version` | literal `1` | Unknown/older versions go through `migrate()`; unreadable ⇒ discard + auto layout |
| `viewport` | `{ x: number, y: number, zoom: number }` | `zoom` clamped to `[0.1, 2]`; finite numbers only |
| `blocks` | `Record<BlockKey, { x: number, y: number }>` | `BlockKey` = `agent:<uuid>` \| `env:<uuid>` \| `res:<uuid>`; finite numbers; ≤ 2 000 entries |
| `annotations` | `Annotation[]` | ≤ 500 items; see 1.2 |
| `annotationsHidden` | boolean | default `false` (FR-039 "hideable all at once") |
| `panelWidth` | number | side panel width, `[320, 1200]`, default 480 |
| `updatedAt` | ISO date-time | for `storage`-event conflict resolution (newest wins) |

Rules:
- Positions are **top-left in flow coordinates**. A block with no stored position is placed by the free-slot
  finder (new item) or by the auto layout (first open / empty arrangement).
- **Reconcile** on every data change: positions whose entity no longer exists are pruned (after the entity
  has been absent from two consecutive successful fetches, to survive transient errors); annotations are never
  pruned automatically.
- Resource ports inside an environment have **no stored position** (they are laid out by their environment
  block). Only standalone resources (`res:` keys) have positions.

### 1.2 Annotation (discriminated union on `kind`)

Common fields: `id` (uuid v4, generated client-side), `kind`, `x`, `y`, `z` (integer order within the
annotation layer), `color` (one of `paper | sun | mint | sky | rose | ink` — token-mapped, both themes).

| `kind` | Extra fields | Rules |
|---|---|---|
| `note` | `w`, `h`, `text` | `text` ≤ 4 000 chars; plain text only (rendered as text, never HTML); min 120×80 |
| `text` | `w`, `text`, `size: "s" \| "m" \| "l"` | `text` ≤ 1 000 chars; wraps inside `w` |
| `rect` | `w`, `h`, `style: "solid" \| "dashed"` | min 40×40 |
| `arrow` | `x2`, `y2`, `head: "end" \| "both" \| "none"` | free endpoints in flow space; not attached to blocks; never confusable with a connection (dashed-free, ink color, no label) |
| `group` | `w`, `h`, `label` | `label` ≤ 80 chars; min 200×140 |

Validation: Zod schema `ArrangementSchema` (see contract). Text is user-authored and stays local, but is
still treated as untrusted on read (length caps, string type, rendered via React text nodes).

**Group membership** (FR-038) is **not stored**. It is computed: a block or annotation belongs to a group
when its bounding box is fully inside the group's rectangle at the moment the group drag starts. Consequences:
moving a block out removes it from the group automatically; deleting a group leaves blocks untouched.

### 1.3 Personality preference — key `nexus.personality`

| Field | Type | Rules |
|---|---|---|
| `enabled` | boolean | default `true`; effective value is `enabled ∧ ¬forcedColors` |

Validated on read with `PersonalitySchema` ([workspace-storage.md](./contracts/workspace-storage.md)); invalid
or unreadable ⇒ default `{ enabled: true }`.

### 1.4 Theme preference — key `nexus.theme` (existing)

Unchanged: `"system" | "light" | "dark"`, default `system` (`apps/web/src/shared/theme/index.ts`).

### 1.5 WorkspaceSelection — `sessionStorage` key `nexus.workspace.selection`

| Field | Type | Rules |
|---|---|---|
| `version` | literal `1` | other values ⇒ default |
| `selected` | `(BlockKey \| annotation uuid)[]` | ≤ 200 items; keys whose entity no longer exists are dropped on read |

Purpose: restore the canvas selection when the person returns from a page outside the canvas (FR-024,
US10-AS6). Validated with `SelectionSchema`; invalid ⇒ `{ version: 1, selected: [] }`. Session-scoped by design
(a new tab starts with no selection).

---

## 2. View models (derived, in memory)

### 2.1 Block

| Field | Source |
|---|---|
| `key` | `agent:<id>` / `env:<id>` / `res:<id>` |
| `kind` | `agent` \| `environment` \| `resource` |
| `name`, `status`, `statusReason?` | AgentSummary / EnvironmentSummary(+detail) / ResourceSummary |
| `facts` | agent: model, reasoning effort (`modelSettings.effort`, from agent detail), provider label · machine: operating system (template name + `image.base`), configured CPU cores and memory, live CPU % and memory use (or "unavailable"), resolution · resource: type, exclusive, origin |
| `activity?` | agent only: live ExecutionSummary `activity` + task (truncated) of its non-terminal executions |
| `ports` | environment only: `ResourcePort[]` |
| `pendingApprovals` | ApprovalRequest[] filtered by `agent.id` (agent) |
| `position` | arrangement or placement |
| `a11yLabel` | sentence from `describeBlock()` |

### 2.2 ResourcePort (resource inside an environment block)

`resourceId`, `type`, `name`, `status`, `inUse` (some live execution's `activeResourceId === resourceId`),
`heldByUser` (`resource.control_changed`), `pendingApprovals` (by `resource.id`), `a11yLabel`.

Belongs to environment E when `originKind = "environment" ∧ originId = E` or the resource is manual and its
config `environmentId = E` (existing `followsEnvironment()` rule, reused, not re-implemented).

### 2.3 Connection

| Field | Source / rule |
|---|---|
| `key` | `conn:<agentId>:env:<envId>` (machine bundle) or `conn:<agentId>:res:<resourceId>` (standalone resource); stable across `PATCH /grants`, which returns a new grant id |
| `target` | `{ kind: "environment", environmentId }` (whole machine) \| `{ kind: "resource", resourceId }` |
| `members` | `ConnectionMember[]` — one per active grant: `{ grantId, resourceId, resourceType, capabilities, restrictions }` (exactly one for a standalone resource; 1–n for a machine) |
| `label` | machine: per resource type + capability labels, e.g. "Screen: see, use · Browser: read"; resource: capability labels; truncated with "+n" |
| `state` | `active` \| `partly_unavailable` / `unavailable` (member resources not `available`, FR-019) \| `busy` (a live execution of this agent is using a member resource) |
| `asksApproval` | any member capability whose effective policy requires approval |
| `a11yLabel` | "{Agent} can use {Machine}: screen (see, use mouse and keyboard), browser (read pages)" |

Invariant (FR-016, FR-044, US3-AS5): **the union of all connection members equals the set of active resource
grants** returned by `GET /grants?active=true`; each grant belongs to exactly one connection. There is no
client-only connection. Tool grants (`targetKind = "tool"`, M3) are
not drawn yet; when integrations exist they become ports on an integration block (out of scope here).

### 2.4 ApprovalPin

`approvalId`, `agent`, `resource?`, `operation`, `capabilityKey`, `paramsMasked`, `requestedAt`,
`expiresAt?`. Anchored on the agent block and the resource port; actionable only while the WS state is
`open` and the approval is `pending` in the latest cache. Renders the existing approval card component.
Several pending approvals on the same block/port render as **one** pin with a count. The pin keeps a constant
on-screen size (≥ 24 × 24 px) at every zoom level, uses `--nx-status-attention` + the approval icon, and sits
above blocks and edges (FR-023 "visually prominent").

### 2.5 ConnectionDraft (interaction state)

Lifecycle:

```text
idle ──drag from handle / "Connect to…" / C──▶ choosing_target
choosing_target ──drop on incompatible / Esc──▶ idle (+ plain message when refused)
choosing_target ──drop on compatible target──▶ panel_open
panel_open ──target or source disappears──▶ aborted (message) ──▶ idle
panel_open ──pair connected meanwhile (other tab)──▶ exists (open existing connection) ──▶ idle
panel_open ──confirm──▶ submitting
submitting ──201──▶ created ──▶ idle (edge appears from server data)
submitting ──4xx/5xx──▶ panel_open (error shown, nothing drawn)
```

### 2.5b MachineGrantDraft (whole-machine connect, FR-043)

`agentId`, `environmentId`, `sections: { resourceId, selected: string[], restrictions }[]`.

```text
panel_open ──confirm──▶ applying (POST /grants per selected section, sequential; created[] recorded)
applying ──all 201──▶ created ──▶ idle
applying ──any failure──▶ compensating (DELETE each in created[], newest first)
compensating ──all withdrawn──▶ panel_open (error names resource + reason; nothing drawn)
compensating ──a DELETE fails──▶ compensation_failed ──▶ panel_open with a warning that names the failing
    resource, the grants that are STILL ACTIVE and the reason ("It is still active — remove it from the line");
    the line for the surviving grants is drawn from server data (truthful); announced assertively; never
    "Nothing was changed"
```

Changing an existing bundle computes a per-resource diff (add ⇒ POST, change ⇒ PATCH, cleared ⇒ DELETE) and
applies it with the same compensation rule for additions.

### 2.5c SidePanelState (FR-045..FR-047)

`open: null | { kind: "environment", environmentId } | { kind: "agent", agentId } | { kind: "resource", resourceId } | { kind: "models" }`,
mirrored in the URL search param `open` (`env:<id>` / `agent:<id>` / `res:<id>` / `models`; Zod-validated, an
invalid or unknown value ⇒ `null`), width (persisted per browser in `nexus.workspace.v1.panelWidth`). Panels:
machine panel (`environment`), agent card (`agent`), resource panel for standalone resources (`resource`:
details + approval settings, FR-052), models panel (`models`, FR-051). Closing restores focus to the
originating block or control; viewport and selection are never changed by opening/closing.

### 2.6 WorkspaceSyncState

`ws: ConnectionState` (existing `NexusWs` states) and `stale: boolean` (`ws ≠ open` or a refetch after
reconnect is still running). `stale ⇒` banner "Out of date — reconnecting", approve/reject and connection edits
disabled.

---

## 2.7 BlockKindDefinition (registry, FR-053)

| Field | Meaning |
|---|---|
| `kind` | `agent` \| `environment` (label "Machine") \| `resource` \| `integration` (reserved) \| `host` (reserved) \| annotation kinds (`note`, `text`, `rect`, `arrow`, `group`) |
| `available()` | whether the platform supports it now (reserved kinds: `false` until their endpoints exist) |
| `label`, `icon` | create-menu entry |
| `QuickCreateForm` | minimal form with defaults (inventory contract) |
| `ports(block)` | connectable sub-targets (machine: its resources; integration: its tools; host: folders/terminal) |
| `canConnectFrom(kind)` | compatibility for drag-to-connect and drag-to-empty |
| `describe(block)` | a11y sentence |
| `panel` | side panel component (machine panel, agent card, models panel…) |

## 2.8 QuickCreateDraft

`kind`, `at: {x, y}` (flow coordinates of the click/drop), `connectFrom?: agentId` (drag-to-empty),
`values` (form). Lifecycle:

```text
open ──submit──▶ submitting
submitting ──server rejects (4xx/5xx)──▶ rejected: the form stays open with the error; nothing placed
submitting ──201──▶ created: block placed at `at`; if `connectFrom`, the connect panel opens
created ──item later fails on the platform (e.g. environment → failed: not enough capacity)──▶ the block STAYS
    at `at` showing state + reason with Retry (Start), Edit and Delete — never a silent disappearance
    (spec edge case); grants held for a drag-to-empty machine are discarded and nothing is granted
open | submitting(before 201) ──cancel / Esc──▶ cancelled: nothing created, draft line removed
```

## 3. Design tokens (identity data)

Token names, roles, values for light/dark and required contrast pairs are defined in
[contracts/design-tokens.md](./contracts/design-tokens.md). Tokens are CSS custom properties on `:root`
(light) and `:root.dark, :root[data-theme="dark"]` (dark), mapped onto HeroUI v3 variables.

## 4. Status vocabulary (FR-006)

One table drives `StatusMark` (icon + label + tone) for every status in the product:

| Domain | Values | Tone |
|---|---|---|
| Execution state | queued, initializing, running, waiting_for_approval, paused, completed, failed, cancelled, interrupted (+ tool `outcome unknown` where shown) | neutral / progress / active / attention / paused / success / danger / neutral / danger |
| Environment state | creating, starting, running, stopping, stopped, restarting, failed, deleting (`ENVIRONMENT_STATES`) | progress / progress / active / progress / neutral / progress / danger / progress |
| Resource status | available, unavailable, disconnected, unauthorized | success / neutral / danger / danger |
| Agent status | enabled, disabled, misconfigured | success / neutral / attention |
| Connection | active, unavailable, busy, asks approval | neutral / neutral-dashed / active / attention |

Each value has a distinct icon (shape), so no pair is distinguished by color alone; the mapping table is unit
tested to have no duplicate icon within a domain.
