# UI simplification: conversation-first, GNOME-native look

Date: 2026-12-08. Status: draft for owner approval. Visual contract: `DESIGN.md` (repo root).

## Intent

The owner wants the NEXUS web app minimal, lean and more intuitive, with "the best usability and design possible". Today it feels heavy:

- 11 top-level navigation items, most of them backend nouns (Executions, Environments, Resources, Host access, Integrations, Approvals, Audit, Providers). The user has to learn the internal model to do anything.
- The home is the canvas (spec 002, ADR-0008). Talking to an agent, the main use, is three clicks deep inside its side panel. The canvas page stacks about 20 overlapping layers (toolbar, status strip, stale bar, outline, first-run, create menu, three quick popovers, three connect panels, approval popover, six side-panel kinds, command palette, keyboard help).
- The owner decided to remove the canvas entirely.

Later, NEXUS becomes a cross-platform desktop app that first looks native on Linux GNOME (project 2, below). This project already adopts that visual language, so the browser and desktop versions share one look.

## Goals

1. Conversation-first home: open NEXUS, type to an agent.
2. Four places instead of eleven: Agents, Machines, Activity, Settings, plus Home, Inbox, Search and recent chats in the sidebar.
3. One queue for everything that needs the person (Inbox), reachable from anywhere, with keyboard approve/deny.
4. Watching an agent on a machine happens beside the conversation, not on another page.
5. GNOME (libadwaita) visual language, implemented with our own React and CSS, no GTK or libadwaita code.
6. Keep the product's own personality: pixel mascots per agent, Bricolage Grotesque for the greeting, the "gate pulse".

## Non-goals

- No permission-model or execution changes. The only backend additions are two read-only, owner-scoped endpoints (owner decision 2026-12-08): recent conversations across all agents (for the sidebar) and a unified activity feed over executions, approvals and audit records with server-side ordering, cursor pagination and filters (agent, machine, kind, outcome; also feeds the gate pulse counts). Both go through the same auth as today, return only data the owner can already read, and get contract and integration tests. Every flow that works today (run task, chat, grant and revoke access, approve, start and stop a machine, take control, memory, providers) keeps the same outcome.
- No new component library. HeroUI v3 stays as the primitive layer, restyled through tokens.
- The desktop shell (project 2) is not built here.
- No token streaming, no silent compaction (spec 003 rules stand).

## Anti-goals (failure even if it "works")

- Any security-relevant action becomes less visible: an approval that is easier to miss, access that is harder to see or revoke, a take-control that is harder to find.
- The app looks like a generic shadcn or GNOME clone with no NEXUS identity.
- Motion that ignores `prefers-reduced-motion`, or status shown by colour alone.
- A phase that leaves the app broken between deliveries.

## Constraints

- Stack: React 19, Vite 7, Tailwind 4, HeroUI v3, TanStack Router, lucide icons, Playwright e2e, vitest. Tokens in `apps/web/src/shared/theme/tokens.css` (primitives `--nx-p-*`, roles `--nx-*`, HeroUI mapping) with a contrast test (`apps/web/tests/theme/contrast.test.ts`).
- Personality exists (`apps/web/src/shared/personality/`: Piixpal sprites Nori, Pip, Kuro, Mochi; stickers; on/off switch read by `readPersonality()`), with an allowlist build check.
- Light and dark themes, both must pass the contrast test. WCAG AA, keyboard reachable, visible focus.
- Removing the canvas supersedes ADR-0008: a new ADR records it.
- Many e2e specs target the canvas (`tests/e2e/redesign/*`, `a11y-all-views`, `us7-dashboard`). They are rewritten or deleted with the screen they cover, never left failing.

## Approaches considered

- **A. Phased migration on the current app (chosen).** New shell and home first, then one screen at a time, canvas deleted last. The app works after each phase; each phase has its own finish gate. Cost: old and new screens coexist for a few phases.
- B. Rewrite the whole UI layer on one branch. Consistent at once, but one huge review at the end and high risk to approvals and access flows.
- C. Parallel `/v2` app and switch at the end. Side-by-side comparison, but duplicates routes, live sync and WebSocket state for a single-user app.

The owner asked for the most recommended option: A.

## Decisions (owner)

- Remove the canvas. Home is the conversation.
- Style: "mix" (Apple calm structure, Airbnb progressive disclosure and stepwise creation), with original NEXUS touches (mascots, Bricolage greeting, gate pulse), rendered in the GNOME/Adwaita language, in the browser too.
- References: Apple, Airbnb, Linear, Things 3, Claude.ai/ChatGPT, Notion/Campsite, incident.io (details and borrow/avoid in `DESIGN.md`; Lazyweb board https://www.lazyweb.com/agentic-search/f634e105-13ff-40ce-b710-0502b594fa08).

## Decisions (mine, correctable)

- Access is granted on the agent page ("Can use" section: machine or resource plus capability toggles, same rules and approval defaults as today). The machine page shows a read-only "Used by" summary. Reason: the everyday question is "what can this agent do?".
- Approvals live in two places: inline in the conversation and in the Inbox (one queue, list left, detail right, `A` allow, `D` deny). The Approvals page and the home approvals widget merge into the Inbox.
- Activity merges Executions history, Approvals history and Audit into one filterable timeline (filters: agent, machine, kind, outcome). The gate pulse sits at its top and as a small sidebar indicator.
- Settings has a sub-navigation: Models (today's Providers), Permissions, General, Appearance (theme, personality, accent), Account. Host access and Integrations move under Machines as kinds of things agents can use.
- Creation (agent, machine, resource) uses short step sheets (Airbnb style), reusing the logic of `features/workspace/create/quick-*.tsx`.
- Machine screen panel beside the conversation reuses `features/monitor` (`live-view`, `capture-strip`, `take-control`, `input-overlay`) and `workspace/side/conversation-with-screen.tsx`. It opens when the agent first uses the desktop and closes when it stops; it has Take over, Pause, Expand, Close and a strip of recent captures. On narrow screens it becomes a "Screen" tab above the chat.
- Accent: NEXUS indigo by default; on Linux the desktop shell (project 2) may pass the system accent from the freedesktop appearance portal. Browser keeps indigo.
- UI font: Inter (the base of GNOME's Adwaita Sans) via `@fontsource-variable/inter`; Bricolage only for the greeting and page titles; Geist Mono for technical facts. Geist stays only if needed for a transition.
- Window chrome in the browser: a GNOME-style header bar per pane (sidebar header with Search and New chat, content header with title and main menu). No fake window controls in the browser; the desktop shell adds them.

## Calls after the builder check (mine, correctable)

- **Machine chip in the composer** never grants access and never changes what the agent may do. It lists the machines the agent can already use, picks which one the screen panel shows, and links to "Can use" on the agent page when the list is empty. Conversations stay machine-agnostic in the API.
- **Inbox content**: approvals, memory notes awaiting review, and handoffs awaiting confirmation. Each kind has its own row and its own meaning for `A` (allow/approve/confirm) and `D` (deny/reject/decline). Failed or stalled executions are not Inbox items; they show in Activity and in the conversation.
- **Screens the new structure did not name**:
  - Approval policies ("which actions need your OK") → Settings › Permissions, a first-level Settings entry, plus a link from each agent's "Can use".
  - Platform preferences (live view, waiting limits, retention) → Settings › General.
  - Run a one-off task → "Run task" on the agent page and in Cmd+K; prompt test and quality panels → agent page sections.
  - Execution detail stays at `/executions/$executionId`, opened from Activity, Inbox and conversations; it is restyled in phase 6, never redirected.
- **Machine screen panel lifetime**: opens when the agent first uses the desktop in the current turn; stays open until the person closes it or the turn ends; never closes while take-control is active. Take over in the panel opens the existing take-control flow unchanged (same confirmation, same agent pause and audit); it only moves the entry point next to the chat.
- **Home during phases 1–2**: phase 1 keeps the canvas at `/`. Phase 2 moves it to a temporary `/map` route (old `/?open=...` links redirect there) and makes the conversation home `/`. Canvas e2e specs are pointed at `/map` in phase 2 and deleted in phase 7.

## Phases

1. **Foundation.** Tokens refined to the Adwaita language (radius, boxed-list, header bar, pill buttons, toasts), Inter font, layout shell (split sidebar with header, Home, Inbox, Search, Recent, four places). Old pages still reachable under the new sidebar. New ADR superseding ADR-0008 (canvas) is written here.
2. **Home and conversation.** Conversation-first home (greeting, composer with agent and machine chips, "Needs you" and "Running" boxed lists, empty and first-run states). Conversation view moved out of the canvas side panel into the main pane. Machine screen panel beside it.
3. **Inbox.** Merge approvals page and home approvals; keyboard flow; inline approvals unchanged in behaviour.
4. **Agents.** List and agent page with "Can use" (grant and revoke without the canvas), instructions, memory, history; step sheet for new agent.
5. **Machines.** List and machine page (thumbnail, start/stop, logs, "Used by"); host access and integrations as kinds; step sheet for new machine and resource.
6. **Activity and Settings.** Unified timeline with gate pulse; settings sub-navigation.
7. **Canvas removal.** Delete `features/workspace` canvas code, `@xyflow/react`, `@dagrejs/dagre`, canvas unit and e2e tests, arrangement storage on the client; redirects from old routes (`/executions`, `/approvals`, `/audit`, `/providers`, `/environments`, `/resources`, `/host`, `/integrations`, `/?open=...`) to their new homes.

Each phase ends with the `/ui` finish gate: typecheck and lint, unit tests, affected e2e specs, screenshots at 375 px and 1280 px in light and dark, every required state forced (empty, loading, error, long content, offline), no console errors, contrast test green.

## Project 2 (later, separate design): desktop shell

Tauri v2 (system webview: WebKitGTK on Linux) wrapping the same UI, `decorations: false` with our header bar as drag region, GNOME window controls (close only by default, right side), Node services bundled as a sidecar, native notifications for approvals, system accent on Linux. Risks to settle then: WebKitGTK rendering differences (run e2e on Playwright WebKit too), packaging the Node services, Docker still required. Electron is the fallback if WebKitGTK blocks.

## Left to the builder

- Exact component split and file layout inside `apps/web/src`.
- Which HeroUI primitives to restyle versus small custom components (record each custom one in `DESIGN.md`).
- Route names (keep them short and stable; old routes redirect).
- Exact shape of the two read-only endpoints (paths, cursor format), following the existing API conventions in `packages/contracts`. The recent-conversations endpoint lands in phase 2, the activity feed in phase 6. Any other backend need: stop and ask.
