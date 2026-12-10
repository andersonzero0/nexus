# UI phase 2: conversation-first home Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Opening NEXUS lands on a conversation-first Home (greeting, composer, what needs the person, what is running); chats live in the main pane at `/c/<id>` with the machine screen beside them; the canvas moves to `/map`.

**Architecture:** Reuse `ConversationView`, `Composer`, `LiveView` (which already owns take-control) and the existing create-conversation API; add one read-only endpoint for recent conversations across agents. New code lives in `features/home`, `features/chat` and `shared/personality`; the canvas keeps working unchanged under `/map` until phase 7.

**Tech Stack:** React 19, TanStack Router and Query, HeroUI v3, Tailwind 4 tokens, NestJS 11 + Drizzle (control plane), zod contracts, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-ui-simplification-design.md` (phase 2), visual contract `DESIGN.md` (sections 3 to 8), `docs/adr/0011-conversation-first-gnome-shell.md`. Phase 1 plan: `docs/superpowers/plans/2026-12-08-ui-phase-1-foundation.md`.

## Global Constraints

- Home route `/`; conversation route `/c/$conversationId`; canvas route `/map` (spec: "moves to a temporary `/map` route (old `/?open=...` links redirect there)").
- The only backend addition is one read-only, owner-scoped endpoint: recent conversations across all agents, same auth, cursor pagination, contract and integration tests (spec, Non-goals).
- The machine chip never grants access and never changes what the agent may do; it lists machines the agent can already use and picks which screen the panel shows (spec, "Calls after the builder check").
- Machine screen panel: opens when the agent first uses the desktop in the current turn, never closes while take-control is active, Take over opens the existing take-control flow unchanged (spec).
- Breakpoints: below 768 px drawer, 768 px and up split sidebar, 1280 px and up the machine screen panel sits beside the conversation; below that it is a "Screen" tab above the chat (DESIGN.md section 4).
- Content column max `--nx-column-max` (40 rem) on Home. Tokens only, no hard-coded colours; any new role goes into `tokens.css` and the contrast test.
- Status is never colour alone; mascots are `aria-hidden`; personality off means no mascots (DESIGN.md sections 7 and 8). Sprites come only from the allowlist in `shared/personality/catalog.ts`.
- Motion: CSS transitions with `--nx-duration-*`, none under `prefers-reduced-motion`.
- No token streaming, no silent compaction (spec 003 rules stand). No permission-model or execution changes.
- Every flow that worked keeps its outcome: chat, send while replying, Stop, approve inline, hand-off, grant and revoke (canvas), take control, run task.
- Commits end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Old deep links still land: `/?open=agent:<id>&conversation=<id>` goes to `/c/<id>`, `/?open=env:<id>` and the other `open` kinds go to `/map?open=...`, and the Activity link of a conversation opens `/c/<id>`. Pinned in Task 2 and Task 4.
2. A conversation whose agent was deleted, whose model is missing, or that is closed: the chat opens read-only with the reason next to the composer; Home never offers a disabled agent. Pinned in Task 4 and Task 5.
3. An approval arriving while the person reads a chat: the inline approval shows in the log and the Inbox badge in the sidebar and on the narrow menu button updates. Pinned in Task 4.
4. Take control: the panel's Close is disabled and explained while control is held, and Take over runs the unchanged flow. Pinned in Task 6.
5. Many chats and very long titles: the sidebar shows the newest 8, titles truncate with the full text as the accessible name, and a chat started elsewhere (second tab) appears without reload. Pinned in Task 3.

---

## File structure

| File | Responsibility |
|---|---|
| `packages/contracts/src/rest/conversations.ts` (+ `openapi.ts`) | `RecentConversationsQuerySchema` reuses `ConversationListQuerySchema`; no new response shape |
| `apps/control-plane/src/modules/conversations/conversations-query.service.ts`, `conversations.controller.ts` | `listRecent` and `GET /conversations` |
| `apps/web/src/features/conversations/api.ts` | `useRecentConversations(limit)` |
| `apps/web/src/app/router.tsx`, `app/legacy-redirects.ts` | `/`, `/c/$conversationId`, `/map`, redirects |
| `apps/web/src/shared/personality/agent-mascot.tsx` | `AgentMascot` with state |
| `apps/web/src/app/recent-chats.tsx` | "Recent" list and "New chat" in the sidebar |
| `apps/web/src/features/chat/chat-page.tsx`, `chat-header.tsx`, `screen-panel.tsx`, `agent-machines.ts` | Conversation page, its header, machine screen panel, machines an agent can use |
| `apps/web/src/features/home/home-page.tsx`, `greeting.ts`, `start-composer.tsx`, `needs-you.tsx`, `running.tsx` | Home |
| `tests/e2e/redesign/home.spec.ts` | Home and chat flows end to end |

---

### Task 1: Recent conversations endpoint

**Files:**
- Modify: `packages/contracts/src/openapi.ts` (register `GET /conversations`, tag `conversations`, response `ConversationListSchema`)
- Modify: `apps/control-plane/src/modules/conversations/conversations-query.service.ts` (list at line ~120), `conversations.controller.ts` (line ~54)
- Test: `apps/control-plane/test/integration/conversations-recent.test.ts`

**Interfaces:**
- Consumes: `ConversationListQuerySchema` (`archived`, `limit` 1..200 default 50, `cursor`), `ConversationSummary`, `Page`.
- Produces: `GET /conversations?archived&limit&cursor` returns `Page<ConversationSummary>` of the owner's conversations over all agents, newest `lastActivityAt` first, id as tiebreak; `ConversationsQueryService.listRecent(ownerId: string, q: ConversationListQuery): Promise<Page<ConversationSummary>>`.

- [ ] **Step 1: Write the failing integration test** in `conversations-recent.test.ts`, using `startConversationHarness` like `conversations-basic.test.ts`. Tests: `lists conversations of every agent newest first`, `archived=true returns only archived ones`, `pages with a cursor without repeating or skipping`, `never returns another owner's conversations` (seed a second owner as the other integration tests do), `includes conversations of a deleted agent with agent.deleted true`.
- [ ] **Step 2: Run** `pnpm --filter @nexus/control-plane exec vitest run test/integration/conversations-recent.test.ts` → FAIL (404 on `GET /conversations`).
- [ ] **Step 3: Implement** `listRecent` by extracting the query body of `list` into one private method taking an optional `agentId`, so both use the same cursor logic; add `@Get("conversations")` to the controller (declare it before `conversations/:id`), and the OpenAPI entry.
- [ ] **Step 4: Run** the new test and `conversations-basic.test.ts` → PASS. Run `pnpm --filter @nexus/contracts test` (the OpenAPI snapshot or route-count test, if any, updates in this commit).
- [ ] **Step 5: Commit** `feat(api): recent conversations across agents (read-only)`.

### Task 2: Canvas moves to `/map`, new route skeleton

**Files:**
- Create: `apps/web/src/app/legacy-redirects.ts`
- Modify: `apps/web/src/app/router.tsx`, `apps/web/src/features/workspace/side/agent-card.tsx:31,38`, `workspace-page.tsx:92,173,180`, `nodes/machine-thumbnail.tsx:12` (`from: "/"` and `to: "/"` become `/map`), `features/history/history-page.tsx:32`, `app/sections.ts` (`placeOf("/map")` and `placeOf("/c/...")` are `home`)
- Modify (selectors only): every `tests/e2e/**` spec that opens the canvas with `page.goto("/")` or expects the canvas right after sign-in (`redesign/*`, `a11y-all-views`, `us7-dashboard`, `us90`); the spec says canvas specs are pointed at `/map` in this phase
- Test: `apps/web/tests/shell/legacy-redirects.test.ts`, extend `tests/shell/sections.test.ts`

**Interfaces:**
- Produces: `legacyTarget(search: { open?: string; conversation?: string }): { to: "/c/$conversationId"; params: { conversationId: string } } | { to: "/map"; search: { open: string } } | null` (null means stay on Home); `/map` keeps the current `validateSearch` of the index route.

- [ ] **Step 1: Write the failing tests**: `legacyTarget` cases `conversation id present goes to /c/<id>`, `open only goes to /map with the same open`, `invalid or empty search stays` (ids validated with the existing `parseOpen` and `parseConversationParam`); `placeOf` for `/map` and `/c/abc` is `home`; a router test that visiting `/?open=agent:<uuid>&conversation=<uuid>` ends at `/c/<uuid>`.
- [ ] **Step 2: Run** `pnpm --filter @nexus/web exec vitest run tests/shell` → FAIL.
- [ ] **Step 3: Implement.** In `router.tsx` add `mapRoute` (path `/map`, the current index component and `validateSearch`), make the index route (`/`) render a placeholder `HomePage` stub from `features/home/home-page.tsx` (real content in Task 5) and redirect through `legacyTarget` in `beforeLoad`; add the `/c/$conversationId` route with a stub component (real in Task 4). Update the listed `from`/`to` references and the history link (`to="/c/$conversationId"`).
- [ ] **Step 4: Update the e2e specs**: canvas specs `goto("/map")`; sign-in helpers that assert the canvas after login assert the shell instead; `goTo(page, "Home")` stays the place link. Run `pnpm --filter @nexus/web test`, typecheck, then the canvas-touching specs (`prepare.ts` first, redesign suite uses `pnpm test:e2e:redesign`) → PASS.
- [ ] **Step 5: Commit** `feat(web): canvas moves to /map; legacy deep links redirect`.

### Task 3: Recent chats and New chat in the sidebar

**Files:**
- Create: `apps/web/src/app/recent-chats.tsx`
- Modify: `apps/web/src/features/conversations/api.ts` (add `useRecentConversations`), `apps/web/src/app/layout.tsx` (`SidebarBody`: header gets a New chat icon button, a "Recent" section sits between Inbox and the other places per DESIGN.md section 4), `apps/web/src/shared/ui/icons.ts` (`NewChatIcon`)
- Test: `apps/web/tests/shell/recent-chats.test.tsx`

**Interfaces:**
- Consumes: Task 1 `GET /conversations`; `ConversationSummary`.
- Produces: `useRecentConversations(limit = 8)` (query key `[...conversationKeys.all, "recent", limit]`, so the existing `invalidateAndSync(qc, ["conversations"])` refreshes it); `RecentChats({ onNavigate }: { onNavigate?: () => void })`; New chat navigates to `/` and focuses the Home composer (`?focus=composer` is not used: Home focuses its composer on mount).

- [ ] **Step 1: Write the failing tests**: `shows the 8 newest chats as links to /c/<id> with the current one marked aria-current`, `truncates a very long title but keeps the full title as the link's accessible name` (Review Focus 5), `shows status text for replying and waiting-for-approval chats, never colour alone`, `renders nothing but the New chat button when there are no chats`, `a conversation created elsewhere appears after the conversations query is invalidated`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** with `BoxedList`-free plain rows (sidebar rows use `--nx-row-hover` and `--nx-row-selected` like `PlaceLink`); the drawer passes `onNavigate` so choosing a chat closes it. **Step 4: Run** the new tests plus `tests/shell` → PASS.
- [ ] **Step 5: Commit** `feat(web): recent chats and New chat in the sidebar`.

### Task 4: Conversation page `/c/$conversationId` and `AgentMascot`

**Files:**
- Create: `apps/web/src/shared/personality/agent-mascot.tsx`, `apps/web/src/features/chat/chat-page.tsx`, `chat-header.tsx`
- Modify: `apps/web/src/features/conversations/conversation-view.tsx` (accept `hideHeader?: boolean` so the page header replaces the in-view one; behaviour otherwise unchanged), `router.tsx` (stub from Task 2 becomes `ChatPage`)
- Test: `apps/web/tests/chat/chat-page.test.tsx`, `apps/web/tests/personality/agent-mascot.test.tsx`

**Interfaces:**
- Produces: `AgentMascot({ agentId, state }: { agentId: string; state: "idle" | "working" | "needs_you" | "asleep" })`: picks one of `nori | pip | kuro | mochi` deterministically from `agentId`, renders through the existing Piixpal loader and nothing when personality is off, always `aria-hidden`, still (no bob) under reduced motion; `ChatPage()` reads `conversationId` from the route; `chatState(summary: ConversationSummary): AgentMascotState` maps `replying` to `working`, `waiting_for_approval` to `needs_you`, closed or deleted agent to `asleep`, else `idle`.

- [ ] **Step 1: Write the failing tests**: `AgentMascot renders nothing when personality is off`, `picks the same sprite for the same agent id`, `is aria-hidden`; `ChatPage shows mascot, agent name and model in mono, then the log and composer`, `an unknown conversation id shows "This chat no longer exists" with a link home`, `a deleted agent opens read-only with the reason beside the composer` (Review Focus 2), `a pending approval shows inline in the log` (Review Focus 3), `Back to Home` exists on narrow screens.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** `ChatPage` as `HeaderBar` (title = chat title, start = mascot + agent) above `ConversationView fill hideHeader`, inside a column capped at `--nx-column-max` that is centred; keep the rename, archive, delete and hand-off actions reachable (move them into the header bar's end slot via the view's existing handlers).
- [ ] **Step 4: Run** the new tests and `tests/conversations` → PASS.
- [ ] **Step 5: Commit** `feat(web): conversation page in the main pane with agent mascot`.

### Task 5: Home

**Files:**
- Create: `apps/web/src/features/home/greeting.ts`, `start-composer.tsx`, `needs-you.tsx`, `running.tsx`; replace the stub in `home-page.tsx`; `apps/web/src/features/chat/agent-machines.ts`
- Test: `apps/web/tests/home/*.test.ts(x)`, `tests/e2e/redesign/home.spec.ts`

**Interfaces:**
- Produces: `greeting(input: { hour: number; working: number; waiting: number }): { title: string; line: string }` (title by hour: morning, afternoon, evening; line says what agents are doing, e.g. "2 agents are working, 1 needs you", or "Nothing is running." when idle); `machinesOf(agentId): { machines: EnvironmentSummary[]; isPending: boolean }` in `agent-machines.ts` = environments whose desktop port `resourceId` is in `useAgentAccess(agentId).resources` (read-only, no grants created); `StartComposer({ agents, onStarted })` with an agent chip (default: the agent of the most recent chat, else the first enabled one), a machine chip (lists `machinesOf`, picks which screen the chat opens with; empty list links to the agent's page, nothing else), sends through `useCreateConversation(agentId)` then navigates to `/c/<id>` with `search: { machine?: environmentId }` when a machine was picked (the `/c/$conversationId` route validates `machine` as an optional uuid and Task 6 opens that machine first).
- Consumes: `useAgents`, `useRecentConversations`, `useApprovals({ status: "pending" })` (check the item shape in `features/approvals/api.ts`), `useHistory({ state: "running" })` for running tasks, `AgentMascot`, `BoxedList`/`BoxedRow`, `EmptyCompanion`.

- [ ] **Step 1: Write the failing tests**: `greeting` table (morning, afternoon, evening, working and waiting counts, idle); `StartComposer sends to the chosen agent and navigates to the new chat`; `the machine chip lists only machines the agent can already use and never grants`; `no agents shows the first-run state with a Create agent action`; `no model connected shows a Connect a model action and a disabled composer with the reason beside it`; `a disabled or deleted agent is not offered in the agent chip` (Review Focus 2); `Needs you lists pending approvals with agent and machine and links to the Inbox; empty state reads "Nothing is waiting for you"`; `Running lists replying chats and running tasks with status text`; `the composer takes focus on mount`.
- [ ] **Step 2: Run** `pnpm --filter @nexus/web exec vitest run tests/home` → FAIL.
- [ ] **Step 3: Implement** the page as one column (`--nx-column-max`): mascot and Bricolage greeting, composer, then "Needs you" and "Running" `BoxedList`s that render only when non-empty. Loading is skeleton rows, errors use `ErrorState` with retry.
- [ ] **Step 4: Write `tests/e2e/redesign/home.spec.ts`**: seed a scripted provider and agent, open `/`, type a message, expect `/c/<id>` and an agent reply; open `/?open=agent:<id>&conversation=<id>` and land on the same chat; two tabs: a chat started in tab A shows in tab B's Recent without reload. Run via `pnpm test:e2e:redesign`.
- [ ] **Step 5: Commit** `feat(web): conversation-first home`.

### Task 6: Machine screen panel beside the chat

**Files:**
- Create: `apps/web/src/features/chat/screen-panel.tsx`
- Modify: `apps/web/src/features/chat/chat-page.tsx`, `apps/web/src/features/workspace/model/screen-view.ts` only if its width rule can be reused (otherwise leave it for phase 7)
- Test: `apps/web/tests/chat/screen-panel.test.tsx`, extend `tests/e2e/redesign/home.spec.ts`

**Interfaces:**
- Consumes: `machinesOf` (Task 5), `LiveView({ environmentId, desktopResourceId, input, resolution, compact })`, whose `useTakeControlState` owns take-control, and the conversation's tool events to know when the agent first uses the desktop in the current turn.
- Produces: `ScreenPanel({ machines, openRequested, onClose })` with machine picker (when more than one), Expand, Close; at 1280 px and up it sits beside the chat, below that it is a "Screen" tab above the chat; `shouldOpenScreen(events: readonly ExecutionEvent[], turnId: string): boolean` true once a `desktop.*` tool was requested in that turn.

- [ ] **Step 1: Write the failing tests**: `shouldOpenScreen` table (no desktop tool, desktop tool in this turn, desktop tool in an earlier turn only); `opens when the agent first uses the desktop in the turn and stays open when the turn ends`; `Close is disabled with a reason while take-control is held` (Review Focus 4); `a stopped machine shows "Machine stopped" with a Start action instead of a live view`; `narrow width renders a Screen tab above the chat`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** the panel by wrapping `LiveView` (do not reimplement take-control, pause or input). The action caption ("Clicking Create folder…") and the recent-captures strip from DESIGN.md section 4 need execution correlation and stay out of this phase: record them as a deferred item in the Gate result.
- [ ] **Step 4: Run** unit tests and the home e2e additions (a desktop-capable scripted agent opens the panel; Take over still asks for confirmation) → PASS.
- [ ] **Step 5: Commit** `feat(web): machine screen panel beside the chat`.

### Task 7: Phase 2 finish gate

**Files:** `docs/superpowers/plans/2026-12-10-ui-phase-2-home-and-conversation.md` (Gate result), `DESIGN.md` (route names and the deferred caption/captures note), `tests/e2e/redesign/shell-screens.spec.ts` (add `/`, a chat page, `/map`)

- [ ] **Step 1: Run the `/ui` finish gate** (`anti-ui-slop`): contract check of Home and chat against DESIGN.md, required states forced and screenshotted at 375 and 1280 px, light and dark: Home empty first-run, no model, nothing needs you, with data; chat loading, error, deleted agent, machine stopped, take-control active, long title, offline banner.
- [ ] **Step 2: Walk DESIGN.md section 9** (focus visible, contrast test green, reduced motion, personality off, no console errors, no layout shift on load).
- [ ] **Step 3: Run** `pnpm --filter @nexus/web typecheck && pnpm --filter @nexus/web lint && pnpm --filter @nexus/web test && pnpm --filter @nexus/web build`, `pnpm --filter @nexus/control-plane exec vitest run test/integration/conversations-recent.test.ts`, then `pnpm test:e2e` and `pnpm test:e2e:redesign` → all PASS except the known `us90-conversations` US2 failure that also fails on master.
- [ ] **Step 4: Fill the Gate result** below, commit `docs(plan): phase 2 gate result`.

## Gate result

Run 2026-12-10 on branch `ui-phase-2-home`.

- typecheck clean; build ok; unit tests 85 files / 671 tests; control-plane `conversations-recent` 5/5; lint: only the 2 older errors (`tool-entry-captures.test.tsx:20`, `model-vision.test.tsx:43`).
- `pnpm test:e2e:redesign`: 93 passed, 1 failed (`live-work` pause menu, a canvas screen this phase does not touch); the spec passes alone 4/4, so it is a flake of the full run.
- `pnpm test:e2e`: one failure in `us90` US1 (the sidebar's Recent list now shows the chat title, so `getByText("script:chat-basic")` found it); the assertion is now scoped to `main`, and `us90` passes 7/7 alone, including US2 that failed on master before. The other specs of the main suite passed.
- Screenshots at 375 and 1280 px, light and dark, looked at: Home with data, Home first run, no model, error, offline; chat with data, loading, error, unknown id, deleted agent. Take-control active and machine stopped are exercised by `home.spec` (assertions, no screenshot). Fixes made after looking: chat header says "Agent deleted" for a deleted agent, header spacing, "No model is connected yet" wording, more space above Home's composer.
- Section 9: focus visible, contrast (axe) and reduced motion covered by the a11y specs; no console errors and no sideways scroll in the screenshot spec; layout shift under 0.1 on Home and chat (measured in the spec).
- Deferred: machine screen action caption and captures strip (needs execution correlation); a global "API down" banner with retry (screens show their own error state with retry, the sidebar shows the connection badge); full title of a long chat on a phone is only reachable through hover or the Recent row's tooltip; chat actions (rename, archive, delete, hand-off) stay in "Options and usage" instead of the header bar; touch targets of header icon buttons are 40 px, not 44.
