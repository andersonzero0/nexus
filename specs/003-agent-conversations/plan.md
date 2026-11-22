# Implementation Plan: Agent Conversations

**Branch**: `003-agent-conversations` (spec directory; work continues on `master`) | **Date**: 2026-11-18 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/003-agent-conversations/spec.md` · **Design**: [approved design](../../docs/superpowers/specs/2026-11-18-agent-conversations-design.md)

## Summary

The owner talks to an agent in a chat; the agent answers and, when it decides to, uses the tools and grants it already has.
Each reply is a **turn**: a normal execution (limits, approvals, audit, recovery, redaction unchanged) whose starting context is
the conversation so far. Messages sent while a turn works become **pending** and are delivered at the agent's next step boundary
through a new transactional internal route; if the turn ends first, they start the next turn in the same transaction that ends
the old one. Stop cancels and discards pending messages (text back to the input). A context/cost meter suggests an
owner-reviewed handoff note at 60 % of the model window and refuses messages that would not fit; nothing is compacted silently.
History groups tool-using replies under their conversation and hides plain chat. The UI lives in the agent card's reserved area.

**Technical approach** (details in [research.md](./research.md)):
- Storage: `conversations`, `conversation_messages` (owner messages + pending queue), insert-only `conversation_events`,
  `conversation_handoffs`; turns are `executions` with `conversation_id/turn_number/turn_kind/lease_mode`. The model context is
  the concatenation of the turns' existing `transcript_entries` (no copying) (R1, R2).
- Injection: heartbeat reports `inbox.pending`; `POST /internal/v1/executions/:id/inbox` appends pending messages to the turn
  transcript and marks them delivered in one transaction (exactly-once) (R3).
- Terminal hook inside the terminal-state transaction: seal unanswered tool calls with synthetic outcomes, update meter, start
  the next turn with pending messages (R4).
- Turns lease exclusive resources **lazily, all-or-nothing** at their first exclusive call, so a plain "hi" holds nothing (R7).
- Two prerequisites found in the code: the OpenAI-compatible engine must map tool calls/results to the OpenAI chat format
  (Ollama rejects today's payload) (R16), and Ollama's effective window must be probed because it truncates silently (R10).
- Scripted provider extended (conversation-wide scripts, `{{lastUser}}`, `requireInTranscript`, transcript-sized usage,
  small/unknown windows) so every behaviour is tested offline (R15).

## Technical Context

**Language/Version**: TypeScript 5.9 (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) on Node.js 24 LTS; browser ES2022.

**Primary Dependencies**: existing only — NestJS 11, Drizzle ORM 0.45 + drizzle-kit, Zod 4, BullMQ + ioredis, `ws`; React 19,
Vite, HeroUI v3 + Tailwind v4, TanStack Router + Query. **No new dependency.**

**Storage**: PostgreSQL 18 (new tables + additive columns, migration `0009_003_conversations.sql`); Redis 8 unchanged
(dispatch + cancel channel); BlobStore unchanged.

**Testing**: Vitest (unit, integration against Postgres/Redis, contracts), `tests/security` parity runs through conversations,
canary secret scan, Playwright + axe E2E (`tests/e2e/us90-conversations.spec.ts`, named to sort after us1–us9), perf check for SC-001; scripted provider for
determinism; opt-in live Ollama check for the engine mapping.

**Target Platform**: Linux x86_64 workstation, loopback only, local models (Ollama / scripted); no hosted-provider key.

**Project Type**: Local-first web application (SPA + control plane + agent runtime) in the existing monorepo.

**Performance Goals**: platform overhead of a plain reply ≤ 1 s p95 with the scripted provider (SC-001); Stop ≤ 5 s (SC-003,
existing cancel target); pending message delivered at the very next step boundary (no polling delay beyond the heartbeat before
each step); event → UI ≤ 2 s p95 (001 SC-004, unchanged).

**Constraints**: zero new authority (no route or tool can change grants/policies/approvals; handoff turns cannot call tools);
every agent action visible in the chat and audited; no silent compaction or truncation (including Ollama's); exactly-once,
ordered delivery of pending messages; task flow and its E2E tests unchanged; secrets never stored in conversation content.

**Scale/Scope**: single local user; unbounded conversations per agent (list paginated); ≤ 10 pending per conversation; ≤ 3
concurrent executions (shared runner pool with tasks); 6 user stories, 36 FRs, 11 SCs; ~1 new control-plane module, 1 web feature
folder, 1 migration.

All unknowns are resolved in [research.md](./research.md) (R1–R18); no NEEDS CLARIFICATION remain.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

### Pre-research gate — PASS

| Principle / rule | Gate for this feature | Status |
|---|---|---|
| I. Security First (NON-NEGOTIABLE) | A conversation must not add an access path; untrusted text (owner messages, model output, tool output) cannot change permissions; audit kept | PASS — every turn goes through the same Tool Gateway (default deny, current grants per call, approvals, audit); no new tool, grant or capability |
| II. Agent Independence | Conversations belong to the agent, not to an environment | PASS — `conversations.agent_id` only; resources still per call |
| III. Separation of Responsibilities | Runtime only requests; control plane authorizes and persists; UI renders | PASS — the runtime only asks the control plane to deliver pending messages; injection, sealing and turn start are control-plane transactions |
| IV. Modular & Extensible | No provider coupling | PASS — provider-neutral transcript; window learned per provider behind the catalog/verifier port |
| V. Type Safety | Strict TS, zod at every boundary | PASS — new REST/WS/internal schemas in `packages/contracts`; persisted JSON validated |
| VI. Reliability & Durable Execution | Persisted state, explicit failure handling, idempotency, WS not sole history | PASS — turns are executions; pending queue and conversation events in Postgres; idempotent sends; terminal hook is transactional |
| VII. Observability | Every action visible, correlatable | PASS — chat built from execution events; injected messages are execution events too |
| VIII. Human Control (NON-NEGOTIABLE) | Stop at any time; approvals unchanged; request ≠ authorization | PASS — Stop = existing cancel + discard; approvals decided only via the existing endpoint; revocation applies to the next call |
| IX. Frontend | React + TS + Vite, REST + WS only, no authority in UI | PASS — UI shows `canSend`/meter computed by the server |
| X. Testing | Unit, integration, E2E, negative and security cases | PASS — security parity suite through conversations is a first-class gate |
| Workflow | Vertical slice; no unneeded infrastructure; ADRs; dependency checks | PASS — no new service, queue or dependency; ADR-0009 records turn-as-execution + injection |
| Frontend design system | Verify HeroUI components against docs/MCP; tokens; reduced motion; a11y | PASS — procedure in research R18 |

### Post-design re-check (after Phase 1) — PASS

| Principle | Design evidence |
|---|---|
| I | [runtime-gateway.md](./contracts/runtime-gateway.md) §6: gateway unchanged except a **stricter** rule (handoff turns: all tool calls denied) and deferred, all-or-nothing leasing; the new `/inbox` route only appends owner text to the caller's own transcript and is in the allowlist test. [rest-api.md](./contracts/rest-api.md): no conversation route touches grants, policies or approvals; approvals decided only by the existing endpoint. Redaction on every stored text; canary scan extended (SC-011). |
| II | [data-model.md](./data-model.md): no environment reference on conversations; resource scope per turn from current grants. |
| III | Runtime obligations limited to "call `/inbox` before the next step when told" and "do not send a model request past the conversation's limit" (window guard, R9: a refusal to act, never an authorization); sealing, delivery, turn creation, leasing and the limit itself (computed by the control plane, carried in the claim) stay in the control plane. |
| IV | Context window via `model_catalog_entries` + per-provider verifier probing (R10); scripted, Anthropic and OpenAI-compatible engines share the neutral transcript; mapping fix isolated in the engine adapter (R16). |
| V | Zod schemas listed in each contract; `AgentSnapshot` additions optional and validated; DB checks mirror the rules. |
| VI | Exactly-once delivery by single-transaction inbox (R3); terminal hook seals transcript so no tool call lacks an outcome (FR-029); recovery path unchanged and covered by the hook; idempotent `clientMessageId`. |
| VII | `conversation.message_delivered` in the turn's execution stream; conversation event log with backfill; SC-004 test (audit ↔ chat entries). |
| VIII | Stop reuses the 5 s cancel; pending discarded under lock; approvals inline + tray via the same request rows; agent edits apply from the next turn with a visible note. |
| IX | Web consumes only `/api` + `/api/ws`; send-ability and meter come from the server. |
| X | [quickstart.md](./quickstart.md) gate table: unit, integration, contracts, security parity, secrets, E2E (+ unchanged us1–us9), perf. |

No violations. NON-NEGOTIABLE principles I and VIII have no deviations.

## Project Structure

### Documentation (this feature)

```text
specs/003-agent-conversations/
├── plan.md                       # This file
├── research.md                   # Phase 0: findings F1–F5, decisions R1–R18
├── data-model.md                 # Phase 1: tables, state machines, validation, migration
├── quickstart.md                 # Phase 1: gates and validation scenarios V-C1…V-C7
├── contracts/
│   ├── rest-api.md               # /agents/:id/conversations, /conversations/*, /history, additive changes
│   ├── websocket-protocol.md     # conversation:<id>, conversations topics; event catalog
│   ├── runtime-gateway.md        # claim/heartbeat/inbox/gateway/engine changes
│   └── scripted-provider.md      # script schema extensions, models, new scripts
├── checklists/requirements.md
└── tasks.md                      # Phase 2 (/speckit-tasks)
```

### Source Code (repository root) — new (+) and changed (~) paths

```text
packages/
├── contracts/src/
│   ├── rest/conversations.ts            + REST schemas (summary, detail, turn, handoff, send, stop, …)
│   ├── rest/history.ts                  + HistoryItem union, query
│   ├── rest/executions.ts               ~ ExecutionListQuery.kind, ExecutionDetail.conversation
│   ├── rest/approvals.ts                ~ ApprovalView.conversation
│   ├── rest/common.ts                   ~ error codes AGENT_DELETED, PENDING_QUEUE_FULL, CONTEXT_WINDOW_EXCEEDED, PART_OF_CONVERSATION
│   ├── ws/envelope.ts                   ~ topics conversation:<uuid>, conversations
│   ├── ws/conversation-events.ts        + conversation event catalog
│   ├── ws/events.ts                     ~ conversation.message_delivered; tool.held reason resource_in_use
│   └── internal/claim.ts, gateway.ts    ~ ClaimBundle.execution.conversation, Heartbeat.inbox, Inbox route + allowlist
├── domain/src/conversations/
│   ├── context.ts                       + meter, estimate, suggest (0.60), refusal
│   ├── message-machine.ts               + pending → delivered | discarded
│   ├── handoff-machine.ts               + handoff states
│   ├── handoff-prompt.ts                + fixed handoff prompt
│   ├── seal.ts                          + synthetic tool results for unanswered calls
│   ├── agent-change.ts                  + snapshot diff → changed aspects
│   └── title.ts                         + auto title
└── testkit/
    ├── src/scripted-provider.ts         ~ placeholders, requireInTranscript, usage "transcript", retryable, handoff
    ├── src/api-client.ts                ~ conversation helpers (send via task | conversation for parity tests)
    └── scripts/chat-*.json              + chat-basic, chat-tool, chat-multistep, chat-approval, chat-long, chat-too-long

apps/control-plane/
├── drizzle/0009_003_conversations.sql   + migration
└── src/
    ├── infra/db/schema/conversations.ts + tables; executions.ts ~ columns; providers.ts ~ context_window_source
    └── modules/
        ├── conversations/               + module
        │   ├── conversations.controller.ts      REST (contracts/rest-api.md)
        │   ├── conversations.service.ts         create, send (lock, validate, pending cap, context refusal), rename/archive, delete
        │   ├── turns.service.ts                 turn creation via shared submission core; terminal hook (seal, meter, hand-over); resume
        │   ├── inbox.service.ts                 /inbox delivery (one transaction)
        │   ├── stop.service.ts                  discard + cancel
        │   ├── handoff.service.ts               handoff turn, draft, confirm/cancel
        │   ├── conversation-events.service.ts   gap-free seq writer + publish after commit
        │   ├── conversations-query.service.ts   detail, turns page, events backfill
        │   └── retention.ts                     whole-conversation retention used by runRetention
        ├── executions/executions.service.ts     ~ extract shared submission core (task path unchanged)
        ├── executions/lifecycle.service.ts      ~ claim builds conversation transcript; heartbeat inbox count; terminal hook registry; context_tokens update in completeStep; frozen turnConfig + model window for turns
        ├── executions/executions-query.service.ts ~ kind filter; recent() tasks only
        ├── executions/delete.service.ts, retention.service.ts ~ PART_OF_CONVERSATION; skip turns; retention-pass registry
        ├── history/                     + GET /history (union query)
        ├── gateway/gateway.service.ts   ~ handoff deny rule; deferred lease acquisition → held resource_in_use
        ├── leases/lease-scheduler.service.ts ~ resume deferred holds FIFO; skip upfront leasing for deferred turns
        ├── providers/verifiers/*        ~ scripted models (3); Ollama effective-window probe (+ source)
        ├── approvals/approval-view.service.ts ~ conversation field
        ├── agents/agents.service.ts     ~ onAgentDeleted registry (conversations registers: discard pending + conversation.closed)
        ├── internal-api/routes.ts       ~ POST /executions/:id/inbox
        └── realtime/topics/conversation.topic.ts, conversations.topic.ts + topics, backfill source

apps/agent-runtime/src/
├── step-loop/step-loop.ts               ~ inbox delivery + window guard (R9) before startStep
├── gateway-client/client.ts             ~ deliverInbox()
├── engine/openai-compatible/*           ~ OpenAI chat mapping + CONTEXT_WINDOW_EXCEEDED (R16)
├── engine/anthropic-direct/*, mastra/*  ~ mapping unit tests (fix gaps found)
├── engine/scripted/scripted-engine.ts   ~ placeholders, requireInTranscript, usage, handoff text
└── engine/factory.ts                    ~ script selection from first `script:` user block

apps/web/src/
├── features/conversations/              + feature
│   ├── api.ts                           query/mutation hooks (contracts types)
│   ├── use-conversation-live.ts         conversation + active-turn subscriptions, seq dedupe, reconnect
│   ├── model/project.ts                 events → chat entries (pure, unit-tested)
│   ├── conversation-list.tsx            list, new, archived toggle (replaces the reserved section)
│   ├── conversation-view.tsx            header, log, composer
│   ├── message-list.tsx, tool-entry.tsx, note-entry.tsx, pending-chips.tsx
│   ├── composer.tsx                     Enter/Shift+Enter, Stop, refusals, restore discarded text
│   ├── context-meter.tsx                meter + handoff suggestion
│   └── handoff-dialog.tsx               generate / edit / confirm / write it myself
├── features/workspace/side/agent-card.tsx ~ Conversation tab + list in the reserved area; open-param.ts ~ conversation param
├── features/history/*                   ~ GET /history, conversation entries
├── features/approvals/*                 ~ link to conversation when present
└── shared/ws/client.ts                  ~ new topic types

tests/
├── security/conversation-parity.test.ts + SC-005 parity; handoff-no-tools; inbox route in allowlist test (~ internal-api-allowlist.test.ts)
├── security/secret-canary.test.ts       ~ conversation surfaces
├── e2e/us90-conversations.spec.ts       + V-C1…V-C7 (UI paths; Playwright runs files alphabetically with 1 worker, so it runs after us1–us9)
└── perf/conversation-overhead.test.ts   + SC-001

docs/
├── adr/0009-agent-conversations.md      + turn = execution, injection at step boundary, deferred leases, no compaction
├── architecture.md, operations.md       ~ conversations, retention, Ollama window note
```

**Structure Decision**: Same multi-app monorepo as features 001/002. Conversations are a new control-plane module that
orchestrates the existing executions module (it never calls adapters or the gateway's internals); the runtime gains one internal
call; the web gains one feature folder mounted in the agent card. Pure rules (meter, state machines, sealing, agent-change diff,
handoff prompt) live in `packages/domain`; every boundary schema lives in `packages/contracts`. dependency-cruiser rules gain:
`modules/conversations` may import `modules/executions` services but not `modules/adapters` or `modules/permissions`;
`modules/agents` and `modules/executions` never import `modules/conversations` (the existing `no-circular` rule): they expose
registries (terminal hook, `onAgentDeleted`, retention passes) that the conversations module fills. Every transaction locks
execution rows before the conversation row (research R6).

## Delivery order (input for /speckit-tasks)

1. **Foundation**: contracts + migration + domain pure functions; engine mapping fix (R16) with its tests; scripted provider
   extensions; shared submission core extracted with the task E2E suite green (FR-034).
2. **US1 (P1)**: conversations module (create/send/list/detail/turns), claim with conversation transcript, terminal hook (seal +
   meter), deferred leases, history/executions filtering, web list + view + composer. → MVP.
3. **US2**: pending queue, `/inbox` route + StepLoop change, hand-over to next turn, Stop/resume (with a Resume control in the
   UI), multi-tab idempotency, lock order execution → conversation.
4. **US3**: inline approval card, tray link, handoff-deny rule, security parity suite through conversations.
5. **US4**: rename/archive/delete, agent-change note, frozen turn configuration, deleted/disabled agent behaviour,
   `GET /history`, retention.
6. **US5**: window probing + meter UI, 60 % suggestion, refusal, in-reply window guard, provider too-long rejection, handoff
   flow (sends refused while a note generates).
7. **US6**: interruption tests (restart mid-tool with pending), limit then continue.
8. **Polish**: a11y pass, canary extension, perf SC-001, ADR-0009, docs, quickstart validation log.

## Complexity Tracking

No constitution violations to justify. Notes on choices that add moving parts, each with its simpler alternative:

| Choice | Why needed | Simpler alternative rejected because |
|---|---|---|
| New insert-only `conversation_events` log + topic | Conversation-level facts (pending, discarded, notes, meter, handoff) need ordered, replayable delivery (FR-032, Principle VI) | Deriving everything from execution events: pending/discarded messages and notes exist outside any turn |
| Deferred lease mode for turns | A plain reply must not wait for or hold a desktop (anti-goal, SC-001) | Upfront leasing (tasks' mode): a "hi" queues behind any task on the same exclusive resource |
| Ollama effective-window probe | Ollama truncates silently past its runtime window (F3), violating FR-028 | Advertised window: silent context loss |
