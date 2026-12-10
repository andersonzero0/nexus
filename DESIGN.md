# NEXUS design contract

Visual and interaction contract for the NEXUS web app (and, later, the desktop shell). Source of the decisions: `docs/superpowers/specs/2026-12-08-ui-simplification-design.md`. Extend this file; do not overwrite it silently.

## 1. Purpose and surface type

NEXUS is a local-first agent OS: the person talks to agents, agents ask to act on machines and resources, NEXUS authorizes and executes. One person runs it on their own computer.

Surface type: **Operate** (precise, restrained), with one warm moment on the home (greeting and mascots). The look is GNOME/libadwaita-native, built from our own React and CSS; no GTK or libadwaita code.

## 2. References

| Reference | Borrow | Avoid |
|---|---|---|
| GNOME / libadwaita (Files, Settings) | Header bar merged with toolbar, split sidebar with its own header, boxed lists, pill and flat buttons, one suggested action per view, bottom toasts with Undo, 12 px window radius | Copying GTK widgets one to one; close-only chrome in the browser |
| Apple (macOS, HIG) | Calm sidebar, large page titles, grouped settings, sheets for creation, two font weights | Heavy translucency that breaks dark-mode contrast |
| Airbnb | Summary row or card that opens detail on demand; creation in short steps, one question per step; friendly copy | Large photos, marketing tone |
| Linear (Inbox) | One queue for what needs you, list left and detail right, keyboard (`A`, `D`, `J`, `K`), Cmd+K | Dense metadata on every row |
| Claude.ai / ChatGPT Atlas | Conversation as home, recent chats in the sidebar, tool steps inline | Hiding what tools did |
| Things 3 | Inviting empty states, one highlight per screen | — |
| Notion / Campsite | Sidebar: Search and Inbox on top, places below | Endless page trees |
| incident.io | Readable timeline: time, who, what | Metric-heavy dashboards |

Lazyweb board: https://www.lazyweb.com/agentic-search/f634e105-13ff-40ce-b710-0502b594fa08

NEXUS-only touches: a pixel mascot per agent (existing Piixpal sprites), a greeting in Bricolage Grotesque that says what agents are doing now, and the **gate pulse** (a thin strip where each agent request is a tick: neutral allowed, amber asked, red denied).

## 3. Tokens

Reuse `apps/web/src/shared/theme/tokens.css` (primitives `--nx-p-*`, roles `--nx-*`, HeroUI mapping). Changes:

- **Font.** UI: Inter variable (`@fontsource-variable/inter`, base of GNOME's Adwaita Sans) as `--nx-font-ui`. Display: Bricolage Grotesque only for the home greeting and page titles. Mono: Geist Mono for ids, steps, durations, model names. Weights: 400 and 500 in UI text; Bricolage may use 500–600.
- **Radius.** Window and boxed lists `--nx-radius-lg` (0.875 rem ≈ 12–14 px); controls `--nx-radius-md`; pills `--nx-radius-full`.
- **Colour.** Keep warm neutrals and the indigo accent (`--nx-accent`). Add `--nx-accent` override hook for a system accent (set by the desktop shell only). Status hues unchanged. Destructive actions use the danger role.
- **Elevation.** Sidebar `--nx-surface-2`, content `--nx-surface-1`, boxed list rows on content with `--nx-line` hairlines; shadows only on floating things (menus, sheets, toasts).
- **Header bar.** New `--nx-headerbar-height: 2.75rem` (≈ 44 px).
- **Spacing.** Existing `--nx-space-*` scale; content column max width 40 rem on Home and Inbox detail.
- **Motion.** Existing `--nx-duration-*` and `--nx-ease-*`.
- Canvas-only tokens (`--nx-z-canvas`, `--nx-z-annotation`, `--nx-z-edge`, `--nx-z-block`) are removed with the canvas.

No hard-coded colours in components; new roles go into `tokens.css` and the contrast test.

## 4. Layout and hierarchy

Mobile first. Breakpoints: < 768 px (sidebar becomes a drawer opened from the header bar), ≥ 768 px (split sidebar 15 rem), ≥ 1280 px (machine screen panel beside the conversation).

Sidebar (top to bottom): header bar (Search, product mark, New chat) · Home · Inbox (count) · Recent chats · spacer · Agents · Machines · Activity (gate indicator) · Settings.

| Screen | Primary action | Structure |
|---|---|---|
| Home (empty composer) | Send to agent | Mascot + greeting; composer with agent chip and machine chip; "Needs you" boxed list; "Running" boxed list |
| Conversation | Reply | Header: mascot, agent name, model (mono). Messages, tool steps (mono, one line each), inline approvals. Machine screen panel at ≥ 1280 px, "Screen" tab below |
| Machine screen panel | Take over | Live view with agent cursor labelled with the agent's name, action caption ("Clicking Create folder…"), Take over, Pause, Expand, Close, recent captures strip |
| Inbox | Allow / Deny | List left (what, which agent, which machine, when), detail right (request, screenshot, effect). `A`/`D`/`J`/`K` |
| Agents | New agent | Boxed list (mascot, name, status, model). Agent page: Can use · Instructions · Memory · History |
| Machines | New machine | Boxed list with live thumbnail. Machine page: screen, start/stop, Used by, logs. Host access and integrations listed as kinds |
| Activity | — | Gate pulse; filterable timeline (agent, machine, kind, outcome) |
| Settings | — | Sub-navigation: Models · Permissions (approval policies) · General (live view, waiting limits, retention) · Appearance (theme, personality, accent) · Account |

Routes (phase 2): Home `/`, a chat `/c/:conversationId` (optional `?machine=<environmentId>` opens that machine's screen first), the old canvas `/map` until phase 7. Old `/?open=agent:<id>&conversation=<id>` links redirect to the chat, other `/?open=…` links to `/map?open=…`.

Not built yet in the machine screen panel (needs execution correlation, planned with the Activity work): the action caption ("Clicking Create folder…") and the recent captures strip. The panel today wraps the existing live view (take over, hand back, Expand, Close).

Creation uses sheets with 2–3 short steps (agent: name and model → what it can use → done).

## 5. Required states

Every screen: empty, loading (skeleton rows, no spinner walls), error (what happened + what to do + retry), long content (long names truncate with full text on hover/focus; long lists virtualise or paginate), offline (API down banner with retry; live views show "reconnecting"). Plus:

- Home: no agents (first run: create agent, connect a model), no model connected, nothing needs you.
- Conversation: agent deleted, machine stopped, approval expired, take-control active.
- Inbox: empty ("Nothing is waiting for you"), item resolved elsewhere (row leaves with a toast).
- Agents/Machines: none yet, machine starting/stopping/failed.
- Disabled controls avoided; when unavoidable, say why next to it.

## 6. Component sourcing

HeroUI v3 primitives (Button, TextField, Switch, Tabs, Modal/Sheet, Tooltip, Dropdown, Skeleton) restyled through tokens. The shadcn/Magic UI registries are not used: the project is HeroUI-based (deviation from the `/ui` default, recorded here). Custom components, each with a reason:

- `HeaderBar`, `SplitSidebar`, `BoxedList`/`BoxedRow`, `Toast` (Undo): GNOME patterns HeroUI does not ship.
- `Composer` (agent and machine chips): extends `features/conversations/composer.tsx`.
- `MachineScreenPanel`: wraps `features/monitor` live view, capture strip, take control.
- `GatePulse`: product-specific.
- `AgentMascot`: wraps existing Piixpal sprites with state (idle, working, needs you, asleep).

## 7. Motion

CSS transitions with the `--nx-duration-*`/`--nx-ease-*` tokens (the project has no Motion library; deviation recorded). What moves: sidebar drawer, sheets, toasts, panel open/close, mascot idle bob (2.4 s), gate pulse drift (slow, 40 s loop). Under `prefers-reduced-motion: reduce`: no bob, no drift, instant panels. Personality off: no mascots or stickers, gate pulse static.

## 8. Accessibility

WCAG AA contrast in light and dark (contrast test). Status = icon + text, never colour alone. Every action keyboard-reachable; visible focus ring; focus moves to the opened panel or sheet and returns on close. Inbox keys documented in a tooltip and Cmd+K. Touch targets ≥ 44 px on mobile. Mascots and pulse are `aria-hidden`; the pulse has a text summary ("38 allowed, 2 asked, 1 denied in the last hour"). Live machine view has a text caption of the current action.

## 9. Finish gate checklist (per phase)

- [ ] `pnpm --filter web typecheck` and lint pass; unit tests pass; affected e2e specs pass.
- [ ] Screenshots at 375 px and 1280 px, light and dark, looked at.
- [ ] Each required state of the touched screens forced and seen.
- [ ] No horizontal scroll at 375 px; focus visible; no console errors; no layout shift on load.
- [ ] Contrast test green; reduced-motion and personality-off checked.
- [ ] `anti-ui-slop` finish gate passes.
- [ ] Every flow that worked before still works (chat, approve, grant/revoke, start/stop machine, take control).
