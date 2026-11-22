---

description: "Task list for Agent Conversations (feature 003)"
---

# Tasks: Agent Conversations

**Input**: Design documents from `specs/003-agent-conversations/`

**Prerequisites**: plan.md, spec.md (US1–US6, FR-001..FR-036, SC-001..SC-011), research.md (F1–F5, R1–R18), data-model.md,
contracts/ (rest-api, websocket-protocol, runtime-gateway, scripted-provider), quickstart.md (gates + V-C1..V-C7)

**Tests**: Included. The constitution (Principle X) requires unit, integration and E2E tests including negative and security
cases, and quickstart.md defines the gates. Test tasks come first inside each phase and MUST fail before the implementation
tasks that satisfy them.

**Organization**: Tasks are grouped by user story, in the order of plan.md "Delivery order" (= spec priority P1..P6).

## Format: `- [ ] T### [P?] [US?] Description with file path`

- **[P]**: parallelizable (different files, no dependency on an incomplete task)
- **[USn]**: user story label (story phases only)
- `contracts/*.md`, `data-model.md`, `research.md` mean the documents under `specs/003-agent-conversations/`
- Where a task says "quote", the text is copied verbatim from the design documents and MUST be enforced exactly (DB constraint
  and/or Zod schema)

## Path Conventions

- Control plane: `apps/control-plane/src/**`; integration tests `apps/control-plane/test/integration/conversations-*.test.ts`
  (the `conversations-` prefix makes `npx vitest run --config vitest.integration.config.ts conversations` run them all);
  unit tests `apps/control-plane/test/unit/`; harness helpers `apps/control-plane/test/helpers/`
- Domain: `packages/domain/src/conversations/**`, tests `packages/domain/test/conversations/`
- Contracts: `packages/contracts/src/**`, tests `packages/contracts/test/`
- Agent runtime: `apps/agent-runtime/src/**`; unit tests `apps/agent-runtime/test/unit/` (shared Vitest include
  `test/**/*.test.ts`), integration tests `apps/agent-runtime/test/integration/`
- Testkit: `packages/testkit/src/**`, scripts `packages/testkit/scripts/*.json`, tests `packages/testkit/test/`
- Web: `apps/web/src/features/conversations/**`, tests `apps/web/tests/conversations/`
- E2E: one new file `tests/e2e/us90-conversations.spec.ts` (one `test.describe` per story, run by `pnpm test:e2e`). The name
  makes it run **after** us1–us9: the suite runs files alphabetically with 1 worker on one fresh DB, and `us10-…` would have
  run between us1 and us2, changing the state later suites see
- Security / secrets / perf: `tests/security/`, `tests/perf/`
- Docs: `docs/adr/0009-agent-conversations.md`, `docs/architecture.md`, `docs/operations.md`

## Guardrails that apply to every task

- **FR-034 / SC-009**: the task flow is unchanged. `tests/e2e/us1-*.spec.ts … us9-*.spec.ts` and the existing integration tests
  are never edited. The only existing test files this feature edits are: `packages/testkit/test/scripted-provider.test.ts`
  (T006), `tests/security/internal-api-allowlist.test.ts` (T065), `tests/security/secret-canary.test.ts` (T127) and the
  placeholder assertion at `tests/e2e/redesign/machine-panel.spec.ts:68` (T126).
- **Zero new authority (Principles I, VIII; FR-018)**: no conversation route and no internal route reads or changes grants,
  policies, approvals, agent configuration, credentials, environments or resources. Approvals are decided only through the
  existing `POST /approvals/:id/decide`. Every tool call of a turn goes through the unchanged Tool Gateway.
- **No hidden tool use (SC-004)**: every action a turn performs is an execution event of that turn and is audited as today.
- **Transactions**: every conversation event is written in the same DB transaction as the change it describes and published to
  `conversation:<id>` only after commit (like `execution_events`).
- **Lock order (research R6)**: every transaction locks execution row(s) before the conversation row; no code waits for an
  execution lock while it holds a conversation lock (the terminal hook, `/inbox`, `completeStep`, Stop, handoff cancel and agent
  deletion lock the execution first; conversation deletion locks its (terminal) turns first; sends, resume and handoff creation
  lock only the conversation).
- **Redaction (FR-036)**: every stored text (messages, titles, seed notes, drafts, event payloads) passes the registry + pattern
  redactor before insert.
- **Types (Principle V)**: TypeScript `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`; every boundary
  payload and persisted JSON validated by a Zod schema from `packages/contracts`.
- **Layers**: `apps/control-plane/src/modules/conversations/**` may import `modules/executions` services but never
  `modules/adapters` or `modules/permissions`; `modules/agents` and `modules/executions` never import `modules/conversations`
  (`no-circular` is an error in `.dependency-cruiser.cjs`): they expose registries (terminal hook, `onAgentDeleted`, retention
  passes) that `ConversationsModule` fills; the runtime and the web never import control-plane code (dependency-cruiser, T001).
- **No new dependency.** Frontend: HeroUI v3 components are verified against the HeroUI docs/MCP before use (never invent
  props); design tokens from spec 002; `prefers-reduced-motion` respected; explicit loading, empty, error and success states.
- **No silent compaction (FR-028)**: no code path summarises, truncates or drops conversation content.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Module/folder skeletons and layer rules. No new service, queue or dependency.

- [X] T001 Add dependency-cruiser rules in `.dependency-cruiser.cjs`: `apps/control-plane/src/modules/conversations` MUST NOT import `apps/control-plane/src/modules/adapters` or `apps/control-plane/src/modules/permissions`; `apps/control-plane/src/modules/agents` and `apps/control-plane/src/modules/executions` MUST NOT import `apps/control-plane/src/modules/conversations`; `apps/web/src/features/conversations` MUST NOT import `packages/domain/src/permissions`; run `pnpm depcruise` (0 errors)
- [X] T002 Create the empty NestJS `ConversationsModule` (imports `ExecutionsCoreModule`, realtime and agents core modules; no providers yet) in `apps/control-plane/src/modules/conversations/conversations.module.ts` and register it in `apps/control-plane/src/app.module.ts`
- [X] T003 [P] Create domain constants in `packages/domain/src/conversations/constants.ts` — quote: `MAX_PENDING_MESSAGES = 10`, `HANDOFF_SUGGEST_SHARE = 0.60`, `PROMPT_GUARD_SHARE = 0.90` (usable share of a `runtime_probe` / `assumed_default` window), `DEFAULT_TOKENS_PER_CHAR = 1/3` (research R9), message text "1–20,000 chars after trim", title "1–120 chars after trim", auto title "first 60 chars of the first message (whitespace collapsed, `…` if cut)", handoff note "≤ 20,000 chars" — and export the folder from `packages/domain/src/index.ts`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Contracts, migration, pure domain rules, the provider message mapping fix (R16), scripted-provider extensions,
the shared submission core, the in-transaction terminal hook registry, the conversation event log and topics.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete. R16 is also a fix for tasks on local models (F1).

### Tests for Foundation (write first, expect FAIL) ⚠️

- [X] T004 [P] Unit tests for the OpenAI-compatible transcript mapping (R16) in `apps/agent-runtime/test/unit/openai-compatible-mapping.test.ts`: assistant text + `tool_calls[{ id, type: "function", function: { name: encoded, arguments: JSON } }]`; each `tool_result` → `role: "tool"` message with `tool_call_id` and text content; image results → text placeholder (+ `image_url` part on a following user message when supported); `opaque` blocks dropped; adjacent user entries merged; order `assistant(tool_calls) → tool(results) → user(injected)` preserved; a 400 whose message matches `context length` / `too long` / `exceeds the available context` / `maximum context` → `EngineError` code `CONTEXT_WINDOW_EXCEEDED`, `retryable = false`
- [X] T005 [P] Unit tests for the Anthropic-direct and Mastra engines' mapping of `tool_call` / `tool_result` / a user entry injected after tool results, and of their provider "context too long" error → `CONTEXT_WINDOW_EXCEEDED` non-retryable, in `apps/agent-runtime/test/unit/anthropic-direct-mapping.test.ts` and `apps/agent-runtime/test/unit/mastra-mapping.test.ts`
- [X] T006 [P] Extend `packages/testkit/test/scripted-provider.test.ts` for contracts/scripted-provider.md: script chosen from the first `user` text block of the transcript that starts with `script:<name>` (a handoff-seed entry is skipped; tasks unchanged); skip as many script turns as there are `assistant` entries; `{{lastUser}}` and `{{userCount}}` substituted and trimmed to 200 chars; `requireInTranscript` missing string → step fails non-retryably with `SCRIPT_CONTEXT_MISSING`; `usage: "transcript"` → input `ceil(chars(sent transcript + system)/4)`, output `ceil(chars(text)/4)`; `error.retryable: false` honoured (default true); script-level `handoff` text returned for `handoff` turns without consuming a script turn; with a window given, `ceil(chars(sent transcript + system) / 4) ≥ window` → non-retryable `CONTEXT_WINDOW_EXCEEDED` (emulated provider rejection), without a window never; every existing script behaves exactly as before
- [X] T007 [P] Unit tests for the pure conversation rules in `packages/domain/test/conversations/title.test.ts`, `message-machine.test.ts`, `seal.test.ts`, `context.test.ts`: auto title = first 60 chars, whitespace collapsed, `…` if cut, result 1–120 chars; message machine allows only `new→delivered` (no active turn), `new→pending`, `pending→delivered`, `pending→discarded` (`delivered`, `discarded` final; anything else → `INVALID_TRANSITION`); seal appends one `tool` entry with one synthetic result per unanswered call derived from the invocation's final status (`CANCELLED`, `OUTCOME_UNKNOWN: the platform stopped while this ran; it was not run again`, `DENIED: …`, `NOT_RUN`) and is a no-op when every call has a result; meter `usedTokens = inputTokens + (cacheReadTokens ?? 0) + outputTokens`, `share = used / window`, `suggestHandoff` when `share ≥ 0.60`, estimate `ceil(chars / 4) + 8`, `limitTokens` = `floor(0.90 × window)` for sources `runtime_probe` / `assumed_default`, `= window` for `provider`, `null` when unknown; refuse when `used + estimate ≥ limitTokens`; unknown window → `share = null`, `limitTokens = null`, no suggestion, no refusal; cost sum with `costPartial` when any turn's price is unknown; meter carries `measuredModelId`; prompt guard: estimate `ceil(chars × tokensPerChar)` (`1/3` without calibration), blocks when the window source is `runtime_probe` or `assumed_default` and estimate ≥ `limitTokens`, never for source `provider` or an unknown window; with a calibrated ratio the guard fires within 5 percentage points of the point where the meter reaches the limit
- [X] T008 [P] Contract tests in `packages/contracts/test/conversations.test.ts`: `ContextMeter`, `ConversationSummary`, `ConversationDetail`, `ConversationTurn`, `Handoff`, `HistoryItem`, send body, PATCH body, every conversation event type and payload of contracts/websocket-protocol.md, topics `conversation:<uuid>` and `conversations`, `conversation.message_delivered` execution event, `tool.held.reason = "resource_in_use"`, `InboxRequest`/`InboxResponse`, `HeartbeatResponse.inbox` (absent ⇒ pending 0), optional `ClaimBundle.execution.conversation`, `ClaimBundle.model.contextWindow` / `contextWindowSource` / `tokensPerChar`, `StepCompletion.promptChars`, `FinishRequest.error.details`, `ContextMeter.limitTokens` / `measuredModelId`, the persisted `AgentSnapshot` with and without `turnConfig`, error codes `AGENT_DELETED`, `PENDING_QUEUE_FULL`, `CONTEXT_WINDOW_EXCEEDED`, `PART_OF_CONVERSATION`; and that payloads valid before this feature still parse (additive only)
- [X] T009 [P] Integration test for the terminal hook registry in `apps/control-plane/test/integration/execution-terminal-hooks.test.ts`: a registered hook runs inside the terminal-state transaction for `finish` (completed / failed), cancel, limit reached and recovery `interrupted`; a hook that throws rolls the terminal transition back; with no conversation rows, task behaviour and events are byte-identical to before

### Contracts (Foundation)

- [X] T010 [P] Add error codes in `packages/contracts/src/rest/common.ts` — quote contracts/rest-api.md "New error codes": `AGENT_DELETED` 409; `PENDING_QUEUE_FULL` 409 `context: { pending: 10 }`; `CONTEXT_WINDOW_EXCEEDED` 409 `context: { usedTokens, windowTokens, limitTokens, estimateTokens }`; `PART_OF_CONVERSATION` 409 `context: { conversationId }`
- [X] T011 [P] Create REST schemas in `packages/contracts/src/rest/conversations.ts` exactly as contracts/rest-api.md "Shared shapes" (`ConversationStatus`, `ContextMeter` incl. `limitTokens: number | null` and `measuredModelId: string | null`, `ConversationSummary`, `PendingMessage`, `ConversationDetail`, `ConversationTurn`, `Handoff`) plus bodies/responses of every Conversations and Handoff route; quote: send `{ text: string(1..20000, trimmed), clientMessageId: uuid }`; PATCH `{ title?: string(1..120), archived?: boolean }`; turns query `?before=<turnNumber>&limit=10` (max 50); events query `?afterSeq=0&limit=500`; confirm `{ note: string(1..20000), title?: string(1..120) }`; handoff create `{ mode: "agent" | "manual" }`; the chat-relevant execution event type list for `ConversationTurn.events`; export from `packages/contracts/src/index.ts`
- [X] T012 [P] Create `packages/contracts/src/rest/history.ts`: `HistoryQuery` `?agentId&from&to&limit=50&cursor` and the `HistoryItem` union quoted from contracts/rest-api.md ("tool-using replies only, newest first, max 20"; `sortAt = lastToolTurnAt`); export from the package index
- [X] T013 [P] Additive changes in `packages/contracts/src/rest/executions.ts` (`ExecutionListQuery.kind: "task" | "all"`, default `"task"`; `ExecutionDetail.conversation?: { id, title, turnNumber, kind } | null`) and `packages/contracts/src/rest/approvals.ts` (`ApprovalView.conversation: { id: string; title: string } | null`)
- [X] T014 [P] WebSocket contracts: `packages/contracts/src/ws/conversation-events.ts` (envelope `{ id, conversationId, seq, type, at, actor, turnId?, payload }` and every type of the catalog: `conversation.created`, `conversation.updated`, `message.accepted`, `message.delivered`, `messages.discarded`, `turn.started`, `turn.ended`, `turn.rejected`, `note.added` with kinds `agent_changed` | `continue_blocked` | `handoff_to` | `handoff_from`, `meter.changed`, `handoff.changed`, `conversation.closed`, plus `conversation.summary_changed` / `conversation.removed` for the static topic); `packages/contracts/src/ws/envelope.ts` (`z.templateLiteral(["conversation:", z.uuid()])` and static `conversations`); `packages/contracts/src/ws/events.ts` (`conversation.message_delivered` actor `user` payload `{ messageId, ordinal, text, stepIndex: number | null }`; `tool.held.reason` gains `resource_in_use`)
- [X] T015 [P] Internal contracts in `packages/contracts/src/internal/claim.ts` (`ClaimBundle.execution.conversation?: { id: string; turnNumber: number; kind: "reply" | "handoff" }`; `HeartbeatResponse.inbox?: { pending: number }`; `ClaimBundle.model.contextWindow?: number | null` , `contextWindowSource?: "provider" | "runtime_probe" | "assumed_default" | null` and `tokensPerChar?: number | null`, turns only; `StepCompletion.promptChars?: number`; `FinishRequest.error.details?: { estimateTokens: number }`) and `packages/contracts/src/internal/gateway.ts` (`InboxRequest { expectedVersion: number; stepIndex: number }`, `InboxResponse { version: number; entries: TranscriptEntry[]; delivered: number }`, `ToolCallResponse` held reason `resource_in_use`, denial code `HANDOFF_NO_TOOLS`)

### Domain (Foundation)

- [X] T016 [P] Implement `autoTitle(text)` in `packages/domain/src/conversations/title.ts` (passes T007)
- [X] T017 [P] Implement the message state machine in `packages/domain/src/conversations/message-machine.ts` (passes T007)
- [X] T018 [P] Implement `sealTranscript(lastEntry, invocations)` returning the synthetic `tool` entry or `null` in `packages/domain/src/conversations/seal.ts` (passes T007)
- [X] T019 [P] Implement `computeMeter`, `estimateMessageTokens`, `shouldRefuse`, `sumCost`, `limitTokens`, `estimatePromptTokens` and `promptGuard` in `packages/domain/src/conversations/context.ts` (passes T007)

### Database (Foundation)

- [X] T020 Create the Drizzle schema in `apps/control-plane/src/infra/db/schema/conversations.ts` for `conversations`, `conversation_messages`, `conversation_events`, `conversation_handoffs` exactly as data-model.md; quote: `agent_id` → `agents` ON DELETE RESTRICT; `title` 1–120 chars; `title_source` `auto | owner`; `seed_note` ≤ 20,000 chars; `continues_from_id` / `continued_by_id` ON DELETE SET NULL and `continues_from_id <> id`; `active_turn_id` → `executions` ON DELETE SET NULL; `next_turn_number` default 1; `context_tokens ≥ 0`; `tokens_per_char` numeric(8,6) NULL, `> 0` when set; `cost_usd` numeric(12,6) default 0; `tool_turns ≥ 0`; `last_seq` bigint default 0; message `status` `pending | delivered | discarded` with the three status checks of data-model.md, UNIQUE `(conversation_id, client_message_id)`, UNIQUE `(conversation_id, ordinal)`, partial index `WHERE status = 'pending'`; events `seq > 0` UNIQUE `(conversation_id, seq)`, `actor` `user | platform | agent`; handoff `mode` `agent | manual`, `status` `generating | ready | failed | cancelled | confirmed`, `draft` ≤ 20,000 chars, partial UNIQUE `(from_conversation_id) WHERE status = 'generating'`; the three `conversations` indexes; export from `apps/control-plane/src/infra/db/schema/index.ts`
- [X] T021 Add columns in `apps/control-plane/src/infra/db/schema/executions.ts` (`conversation_id` → `conversations` ON DELETE RESTRICT, `turn_number`, `turn_kind` `reply | handoff`, `lease_mode` NOT NULL default `upfront` (`upfront | deferred`), `excluded_from_context` NOT NULL default false; checks `(conversation_id IS NULL) = (turn_number IS NULL) = (turn_kind IS NULL)` and `turn_kind IS NOT NULL ⇒ lease_mode = 'deferred'`; UNIQUE/index `(conversation_id, turn_number)`; `AgentSnapshot` gains optional `agentVersion: number`, `grantsDigest: string` and, for turns only, `turnConfig: { instructions: string; modelSettings: ModelSettings; toolKeys: string[] }` validated by Zod on read and write) and in `apps/control-plane/src/infra/db/schema/providers.ts` (`model_catalog_entries.context_window_source` `provider | runtime_probe | assumed_default`, NULL when `context_window` is NULL)
- [X] T022 Write the additive migration `apps/control-plane/drizzle/0009_003_conversations.sql` (+ `drizzle/meta` journal/snapshot) for T020–T021, including the existing immutability trigger function attached to `conversation_events`; the two circular foreign keys (`conversations.active_turn_id` → `executions`, `executions.conversation_id` → `conversations`) added with `ALTER TABLE … ADD CONSTRAINT` after both tables and columns exist; no data rewrite (existing executions become `upfront` tasks); verify with `pnpm db:migrate` on a fresh and on an 0008 database

### Engine mapping fix R16 (Foundation)

- [X] T023 Implement the OpenAI chat mapping and the context-length error mapping in `apps/agent-runtime/src/engine/openai-compatible/openai-compatible-engine.ts` (extract the pure mapper to `apps/agent-runtime/src/engine/openai-compatible/map-transcript.ts`) (passes T004)
- [X] T024 Fix the gaps T005 finds in `apps/agent-runtime/src/engine/anthropic-direct/anthropic-direct-engine.ts` and `apps/agent-runtime/src/engine/mastra/mastra-engine.ts`, and make `apps/agent-runtime/src/step-loop/step-loop.ts` fail the execution with `CONTEXT_WINDOW_EXCEEDED` without retries when the engine throws it (passes T005)
- [X] T025 [P] Opt-in live test in `apps/agent-runtime/test/integration/ollama-live.test.ts`, skipped unless `RUN_OLLAMA_TESTS=1`: against `127.0.0.1:11434` with `qwen2.5:3b`, a two-step tool use followed by a second request that replays the transcript succeeds with no `invalid message format`

### Scripted provider (Foundation, FR-035)

- [X] T026 Extend the script schema and `ScriptedProvider` in `packages/testkit/src/scripted-provider.ts` per contracts/scripted-provider.md (`text` placeholders, `requireInTranscript`, `usage: "transcript"`, `error.retryable`, script-level `handoff`, optional `window` input emulating a provider that rejects too-long prompts) (passes T006)
- [X] T027 Update `apps/agent-runtime/src/engine/scripted/scripted-engine.ts` (placeholders, `requireInTranscript`, transcript usage, handoff text for `bundle.execution.conversation?.kind === "handoff"`, passes `bundle.model.contextWindow` as the emulated window when present) and `apps/agent-runtime/src/engine/factory.ts` (script selection from the first `user` text block starting with `script:<name>`, falling back to the configured default)
- [X] T028 [P] Report three models with windows from `apps/control-plane/src/modules/providers/verifiers/scripted.verifier.ts` — quote: `scripted-1` 32,768, `scripted-small` 2,000, `scripted-nowindow` unknown (`null`), source `provider` — and persist `context_window_source` in `apps/control-plane/src/modules/providers/model-catalog.service.ts`

### Execution core (Foundation)

- [X] T029 Extract the shared submission core from `ExecutionsService.submit` into `apps/control-plane/src/modules/executions/submission-core.ts` (`validateSubmission`, agent snapshot, limits from the agent, redaction of `task`, `execution.submitted` audit) with optional inputs `{ conversation?: { id, turnNumber, kind }, leaseMode, initialEntries, auditDetails }`; `apps/control-plane/src/modules/executions/executions.service.ts` calls it unchanged for tasks; `apps/control-plane/test/integration/us1-rest.test.ts`, `execution-lifecycle.test.ts` and `pnpm test:e2e` us1 stay green (FR-034)
- [X] T030 Add the in-transaction terminal hook registry `registerTerminalHook((ctx, row) => Promise<void>)` to `apps/control-plane/src/modules/executions/lifecycle.service.ts`, invoked from `onTerminal` for every terminal transition (verify `cancel.service.ts` and `recovery.service.ts` reach it through `applyState`) (passes T009)
- [X] T031 Implement `ConversationEventsService` in `apps/control-plane/src/modules/conversations/conversation-events.service.ts`: `append(tx, conversationId, type, actor, payload, turnId?)` locks the conversation row, allocates gap-free `seq` from `conversations.last_seq`, validates the payload with the T014 schema, redacts text, inserts into `conversation_events` (callers lock any execution row they need **before** calling it — lock order R6), queues publication to `conversation:<id>` after commit; `publishSummary(conversationId)` sends `conversation.summary_changed` on `conversations` after commit
- [X] T032 Add realtime topics `apps/control-plane/src/modules/realtime/topics/conversation.topic.ts` (owner check → `error NOT_FOUND`; backfill from `conversation_events` with `afterSeq`, page 500, then `backfill_complete`, same mechanics as `execution.topic.ts`) and `apps/control-plane/src/modules/realtime/topics/conversations.topic.ts` (static, no snapshot, deltas only); register them in `realtime.module.ts` / `event-source.ts` / `backfill.service.ts`
- [X] T033 [P] Add the `conversation:<uuid>` and `conversations` topic types and their event unions to `apps/web/src/shared/ws/client.ts`
- [X] T034 [P] Add conversation helpers to `packages/testkit/src/api-client.ts`: `createConversation`, `sendMessage` (auto `clientMessageId`), `getConversation`, `listTurns`, `stopConversation`, `resumeConversation`, `waitForTurnEnd`, `waitForIdle`, and `runScenario({ via: "task" | "conversation", script, text })` that prefixes `script:<name>` and returns the comparable outcome (execution ids, tool invocation statuses, approval requests, audit records) for parity tests

**Checkpoint**: Foundation ready — `pnpm typecheck && pnpm lint && pnpm depcruise && pnpm test && pnpm test:contracts` green; all
us1–us9 E2E still green; user stories can start.

---

## Phase 3: User Story 1 — Talk to an agent and let it act when needed (Priority: P1) 🎯 MVP

**Goal**: The owner starts a conversation, gets plain replies with full context, and the agent uses its granted tools with each
call visible (collapsed) in the chat; chat-only replies never appear as executions.

**Independent Test**: Quickstart V-C1 — with the scripted provider: `script:chat-basic hello` → reply, no tool, `GET /executions`
unchanged; follow-up → reply echoes the earlier text (`requireInTranscript` passes); `script:chat-tool what time is it?` →
collapsed `clock.now` entry → succeeded; reopen → same entries in the same order; credential removed → refused with the task
wording, text kept.

### Tests for User Story 1 (write first, expect FAIL) ⚠️

- [X] T035 [P] [US1] Integration test in `apps/control-plane/test/integration/conversations-basic.test.ts`: `POST /agents/:agentId/conversations` → `201 { conversation, message: { status: "delivered" }, turn: { number: 1 } }` with auto title; plain reply via `chat-basic` with no tool invocation; follow-up turn 2 receives turn 1's transcript (step passes `requireInTranscript`, text contains `{{lastUser}}`); `chat-tool` turn shows `tool.requested` → `tool.succeeded` in `GET /conversations/:id/turns`; reopen (`GET` detail + turns) returns identical entries in order; refusals before anything is stored (`AGENT_DISABLED`, `AGENT_MISCONFIGURED`, `PROVIDER_CREDENTIAL_MISSING`, `MODEL_UNAVAILABLE`, `PERMISSION_MISSING`) with the same code and message as `POST /agents/:id/executions`; empty/whitespace text and 20,001 chars → `VALIDATION_FAILED`; another owner's ids → 404; a repeated `clientMessageId` returns the first outcome; a plain reply makes exactly one model request (scripted call count) and creates no execution other than its turn (FR-006: no classification step)
- [X] T036 [P] [US1] Integration test in `apps/control-plane/test/integration/conversations-claim.test.ts`: a turn's claim bundle has `execution.conversation = { id, turnNumber, kind: "reply" }`, `transcript` = sealed transcripts of earlier `reply` turns in `turn_number` order (skipping `excluded_from_context`) + this turn's own entries, and `transcriptVersion` = this turn's own version; the runtime appends with it as today; a task's claim bundle is unchanged
- [X] T037 [P] [US1] Integration test in `apps/control-plane/test/integration/conversations-terminal-hook.test.ts`: cancel during a tool call seals the turn with a `CANCELLED` synthetic result; recovery `interrupted` seals `OUTCOME_UNKNOWN`; after any terminal state `active_turn_id` is NULL, `last_activity_at` advanced, `context_tokens` = last step's `input + cacheRead + output`, `cost_usd`/`cost_partial` summed, `tool_turns`/`last_tool_turn_at` set only for turns with ≥ 1 `tool_invocations` row (any outcome), and `turn.ended` + `meter.changed` events emitted in order
- [X] T038 [P] [US1] Integration test in `apps/control-plane/test/integration/conversations-deferred-leases.test.ts` (R7): an agent granted an exclusive desktop that a task holds gets a plain `chat-basic` reply without waiting and without any lease row; a turn calling a tool on that desktop answers `held` `{ reason: "resource_in_use" }`, emits `tool.held`, suspends, and continues (FIFO by request time) when the task releases; acquisition is all-or-nothing in id order (two turns needing desktops A+B never deadlock); the user's wait limit fails the turn with `RESOURCE_UNAVAILABLE`; an environment that stops mid-reply gives the turn the same hold or failure a task gets, visible in its turn events (edge case); tasks still lease upfront (`leases.test.ts` unchanged)
- [X] T039 [P] [US1] Integration test in `apps/control-plane/test/integration/conversations-executions-filter.test.ts`: `GET /executions` (default `kind=task`) never lists turns, `kind=all` does; the `executions` topic snapshot and `execution.summary_changed` / `execution.removed` cover tasks only; `GET /dashboard` (shape unchanged): `executions.active`, `executions.recent`, `executions.last24h` and `successRate24h` count tasks only, spend totals include turns, `recentEvents` contains reply-turn events only of `tool.*` / `approval.*` types (20 plain replies add none); `GET /executions/:turnId` returns `conversation: { id, title, turnNumber, kind }`
- [X] T040 [P] [US1] Web unit tests for the pure projector in `apps/web/tests/conversations/project.test.ts`: conversation + turn events → ordered entries (owner message, agent text, tool entry with status `succeeded | failed | denied | waiting for approval | held | outcome unknown`, note); deduplicate by `seq` per topic; a `conversation.message_delivered` with `stepIndex = n` is placed between the tool entries of step n−1 and the text of step n
- [X] T041 [P] [US1] Web tests in `apps/web/tests/conversations/composer.test.tsx`, `apps/web/tests/conversations/message-list.test.tsx` and `apps/web/tests/conversations/live.test.ts`: Enter sends, Shift+Enter adds a line, empty/whitespace not sent, over 20,000 chars blocked with the limit stated, a refusal keeps the text and shows the server message; message list has `role="log"`, tool entries collapsed by default and expandable with the timeline detail, live-view link while running and captures link afterwards, expired capture shows "expired"; `use-conversation-live` resubscribes both topics with the last seen `seq` after a reconnect and loses nothing (FR-032)
- [X] T042 [P] [US1] E2E (Playwright + axe) `test.describe("US1")` for V-C1 steps 1–5 in the new file `tests/e2e/us90-conversations.spec.ts` (agent card → "New conversation", plain reply, follow-up, tool entry expand, reopen, credential removed → refused, text kept; Executions page unchanged; 0 serious axe violations)

### Implementation for User Story 1

- [X] T043 [P] [US1] Add scripts `packages/testkit/scripts/chat-basic.json` (reply without tools; follow-up turn with `{{lastUser}}` and `requireInTranscript` on the first message) and `packages/testkit/scripts/chat-tool.json` (`clock.now` / `calculator.evaluate` then answer), per contracts/scripted-provider.md
- [X] T044 [US1] Hide turns from task surfaces: `kind` filter (default `task`) in `apps/control-plane/src/modules/executions/executions-query.service.ts` (and `recent()` tasks only); publish `execution.summary_changed` / `execution.removed` for tasks only in `apps/control-plane/src/modules/executions/event-writer.service.ts` and `apps/control-plane/src/modules/realtime/topics/executions.topic.ts`; `ExecutionDetail.conversation` in `apps/control-plane/src/modules/executions/execution-mapper.ts`; in `apps/control-plane/src/modules/dashboard/dashboard.service.ts` keep the response shape and make `active`, `recent`, `last24h` and `successRate24h` tasks only, keep turns in spend totals, and include reply-turn events in `recentEvents` only for `tool.*` / `approval.*` types (research R11) (passes T039)
- [X] T045 [US1] Build the conversation transcript in `LifecycleService.claim` (`apps/control-plane/src/modules/executions/lifecycle.service.ts`): for rows with `conversation_id`, read inside the claim transaction the `transcript_entries` of earlier `reply` turns (terminal, `excluded_from_context = false`, `turn_number` order) and prepend them to the turn's own entries; set `execution.conversation`; skip the `holdsAll` precondition for `lease_mode = 'deferred'` (passes T036)
- [X] T046 [US1] Implement `TurnsService.startReplyTurn(tx, conversation, messages[])` in `apps/control-plane/src/modules/conversations/turns.service.ts`: allocate `turn_number` from `next_turn_number` under the conversation lock; create the execution through the submission core with `lease_mode = 'deferred'`, `turn_kind = 'reply'`, `executions.task` = first message (redacted, ≤ 20,000 chars), one `user` transcript entry per message (oldest first); mark the messages `delivered` (`turn_id`, `delivered_step_index = NULL`, `delivered_at`); emit `conversation.message_delivered` per message on the turn stream and `message.delivered` + `turn.started` on the conversation stream; set `active_turn_id`; admit after commit
- [X] T047 [US1] Implement the conversation terminal hook in `apps/control-plane/src/modules/conversations/turns.service.ts` (registered with T030 on module init) for `reply` turns (the execution is already locked by `applyState`; lock the conversation after it, R6): seal via `sealTranscript` (append the synthetic `tool` entry and bump `transcript_version`), clear `active_turn_id`, update `last_activity_at`, `cost_usd`, `cost_partial`, `tool_turns`, `last_tool_turn_at`, emit `turn.ended { turnId, state, usedTools, error? }` and `meter.changed`, publish the summary (pending hand-over arrives in US2) (passes T037)
- [X] T048 [US1] In `LifecycleService.completeStep` (`apps/control-plane/src/modules/executions/lifecycle.service.ts`), for `reply` turns set `conversations.context_tokens = inputTokens + (cacheReadTokens ?? 0) + outputTokens` and `context_model_id`, and emit `meter.changed` in the same transaction
- [X] T049 [US1] Deferred leases (R7): `apps/control-plane/src/modules/leases/lease-scheduler.service.ts` does not lease exclusive resources at `admit` for `lease_mode = 'deferred'` and, on its tick / `onLeasesReleased`, retries deferred holds FIFO by request time and enqueues `continue`; `apps/control-plane/src/modules/gateway/gateway.service.ts`, before authorize, for a deferred execution calling an exclusive resource with no lease yet, calls `tryAcquire(scope)` all-or-nothing in id order and on busy answers `held` `{ reason: "resource_in_use", retryAfterMs }` with `tool.held` and the existing suspend path; the user's wait limit fails with `RESOURCE_UNAVAILABLE` (passes T038)
- [X] T050 [US1] Implement `ConversationsService` create + send (idle path) in `apps/control-plane/src/modules/conversations/conversations.service.ts`: run the submission checks plus `AGENT_DELETED` before storing anything; `SELECT … FOR UPDATE` the conversation; idempotent `clientMessageId` (return the first outcome); insert the message (ordinal under lock, redacted), emit `message.accepted`, call `startReplyTurn`; until US2, a send while `active_turn_id` is set answers `409 INVALID_TRANSITION` and stores nothing
- [X] T051 [US1] Implement `ConversationsQueryService` in `apps/control-plane/src/modules/conversations/conversations-query.service.ts`: detail with derived `status`, `canSend` + `sendBlockedReason`, `meter` (via `computeMeter` with the catalog window/source of the agent's current model, incl. `limitTokens`), `pending`, `activeTurn`, `lastSeq`, links; list `?archived=false&limit=50&cursor` newest `lastActivityAt` first (works for deleted agents); turns page newest first with chat-relevant events only, `usedTools`, `lastSeq`; events backfill
- [X] T052 [US1] Add `apps/control-plane/src/modules/conversations/conversations.controller.ts` with `GET`/`POST /agents/:agentId/conversations`, `GET /conversations/:id`, `POST /conversations/:id/messages`, `GET /conversations/:id/turns`, `GET /conversations/:id/events` (owner-scoped 404, CSRF guard, Zod validation); wire providers in `conversations.module.ts`; regenerate OpenAPI through `apps/control-plane/src/modules/openapi` (passes T035)
- [X] T053 [P] [US1] Web data layer `apps/web/src/features/conversations/api.ts` (TanStack Query hooks for list, detail, turns, create, send; types from `@nexus/contracts`; refusal errors surfaced with code + message)
- [X] T054 [P] [US1] Pure projector `apps/web/src/features/conversations/model/project.ts` (passes T040)
- [X] T055 [US1] Live hook `apps/web/src/features/conversations/use-conversation-live.ts`: subscribe `conversation:<id>` with `afterSeq = detail.lastSeq` and `execution:<activeTurn.id>` with that turn's `lastSeq`; on `turn.started` subscribe the new turn from `afterSeq: 0`; on `turn.ended` refetch that turn (`GET …/turns?before=<n+1>&limit=1`) and unsubscribe; dedupe by `seq`; resubscribe after reconnect; invalidate lists on `conversations` deltas
- [X] T056 [US1] Entries UI: `apps/web/src/features/conversations/message-list.tsx` (`role="log"`, lazy older turns), `tool-entry.tsx` (collapsed by default; reuses the timeline rendering from `apps/web/src/features/monitor/timeline-entries`; live-view link while running, captures link after, "expired" when expired) and `note-entry.tsx`
- [X] T057 [US1] Composer `apps/web/src/features/conversations/composer.tsx` (HeroUI v3 TextArea + Button verified against docs/MCP; Enter sends, Shift+Enter newline; disabled with an explanation while `!canSend`; keeps text on refusal and shows the server message) (passes T041)
- [X] T058 [US1] View `apps/web/src/features/conversations/conversation-view.tsx` (header with title and status, message list, composer; loading, empty, error and success states)
- [X] T059 [US1] List + mounting: `apps/web/src/features/conversations/conversation-list.tsx` (newest activity first, "New conversation") replaces the reserved section in `apps/web/src/features/workspace/side/agent-card.tsx` (keep `data-testid="agent-conversation"` on the section); opening a conversation switches the agent card to a **Conversation** tab with "Expand" to widen the side panel; `?open=agent:<id>&conversation=<cid>` parsed and Zod-validated in `apps/web/src/features/workspace/side/open-param.ts` (passes T042)

**Checkpoint**: US1 complete — MVP usable: plain chat and tool use, reopen, refusals; task flow unchanged.

---

## Phase 4: User Story 2 — Keep talking while the agent works, and stop it (Priority: P2)

**Goal**: Messages sent during a reply become pending, are delivered at the next step boundary (exactly once, in order) or
start the next reply; Stop cancels within 5 s and returns pending texts to the input.

**Independent Test**: Quickstart V-C2 — `script:chat-multistep go`, send "also check store D" during step 1 → pending, delivered
at step 2, echoed; a message sent while the last step runs starts the next reply; Stop with two pending → cancelled ≤ 5 s, no
tool call after Stop, both texts back in the input; two tabs → one reply at a time, send order kept.

### Tests for User Story 2 (write first, expect FAIL) ⚠️

- [X] T060 [P] [US2] Integration test in `apps/control-plane/test/integration/conversations-inbox.test.ts`: send while a turn is active → `202 { message: { status: "pending" }, turn: null }` + `message.accepted`; heartbeat returns `inbox.pending` (0 for tasks and handoff turns); `POST /internal/v1/executions/:id/inbox` delivers all pending oldest first in one transaction (one `user` entry per message, `delivered_step_index = stepIndex`, `conversation.message_delivered` per message, one `message.delivered`, `transcript_version` bumped); wrong `expectedVersion` → `409 VERSION_CONFLICT` with nothing delivered; a task, a handoff turn, a non-running turn, another runner or a cancel-requested turn → `409 INVALID_TRANSITION`; the 11th pending message → `409 PENDING_QUEUE_FULL` `context: { pending: 10 }` and nothing stored
- [X] T061 [P] [US2] Integration test in `apps/control-plane/test/integration/conversations-handover.test.ts`: a turn that ends (completed, failed, limit reached, interrupted) with pending messages creates, in the same transaction, the next reply turn starting with **all** pending messages oldest first; agent disabled or misconfigured at hand-over → `note.added { kind: "continue_blocked", code, message }`, messages stay pending; `POST /conversations/:id/resume` starts the turn with the same refusals as a send; in that blocked state (pending messages, no active turn) a new send starts **one** turn with all pending messages first and the new one last, never the new one alone (FR-013, FR-014)
- [X] T062 [P] [US2] Integration test in `apps/control-plane/test/integration/conversations-stop.test.ts`: `POST /conversations/:id/stop` marks every pending message `discarded`, emits `messages.discarded { reason: "stopped" }`, returns `{ discarded: [{ id, text }] }` in order, cancels the turn ≤ 5 s with no tool call starting after Stop (SC-003), is idempotent, and the terminal hook starts no next turn; a message sent after Stop but before the turn ends is accepted as pending and starts the next turn normally; 50 runs of Stop racing the turn's own end (finish at the same moment) produce no deadlock and no aborted transaction — each run ends either "cancelled with the pending texts returned" or "ended, then nothing left pending" (lock order R6); Stop with no active turn but pending messages (after `continue_blocked`) discards them and returns their texts with `turn: null`
- [X] T063 [P] [US2] Integration test in `apps/control-plane/test/integration/conversations-concurrency.test.ts`: 20 runs of two concurrent clients sending while a turn works → at most one non-terminal turn at any time, every message delivered exactly once and in acceptance order, none lost or duplicated, retried requests with the same `clientMessageId` deduplicated (SC-002, FR-011)
- [X] T064 [P] [US2] Runtime integration test in `apps/agent-runtime/test/integration/step-loop-inbox.test.ts`: when the heartbeat reports `inbox.pending > 0` for a `reply` turn the StepLoop calls `/inbox` after appending the previous step's tool results and before `startStep`; the transcript order is `assistant(tool_calls) → tool(results) → user(injected)`; the next `chat-multistep` step text echoes `{{lastUser}}`; `VERSION_CONFLICT` fails the turn with `RUNTIME_ERROR`; tasks never call `/inbox`
- [X] T065 [P] [US2] Extend `tests/security/internal-api-allowlist.test.ts`: `/executions/:id/inbox` is the only new internal route, it is bound to the execution token and runner, and it cannot read or change grants, policies, agent configuration, credentials, environments or resources
- [X] T066 [P] [US2] Web tests in `apps/web/tests/conversations/pending-stop.test.tsx`: pending chips shown on `message.accepted { status: "pending" }` and turned into delivered messages on `message.delivered`; Stop puts the discarded texts back in the input joined by a blank line (before any text already typed); `PENDING_QUEUE_FULL` explains the agent must catch up first; a `note.added continue_blocked` renders its reason and a **Resume** button (keyboard reachable) that calls the resume mutation and shows its refusal when the agent still cannot run, and a **Discard** button that calls Stop and puts the texts back in the input
- [X] T067 [US2] E2E `test.describe("US2")` for V-C2 steps 1–5 in `tests/e2e/us90-conversations.spec.ts` (two pages on the same conversation for step 4)

### Implementation for User Story 2

- [X] T068 [P] [US2] Add `packages/testkit/scripts/chat-multistep.json` (3 tool steps with `delayMs` so a message can be sent mid-turn; next turn text echoes `{{lastUser}}`)
- [X] T069 [US2] Pending path in `apps/control-plane/src/modules/conversations/conversations.service.ts`: with `active_turn_id` set, insert the message as `pending` (cap `MAX_PENDING_MESSAGES` under the lock → `PENDING_QUEUE_FULL`), emit `message.accepted { status: "pending" }`; submission checks still run (a disabled agent refuses while its last reply finishes); replaces the US1 `INVALID_TRANSITION`; with no active turn but pending messages (after `continue_blocked`), store the new message as pending too and start **one** turn with all pending messages oldest first (same path as Resume)
- [X] T070 [US2] Return `inbox: { pending }` from `LifecycleService.heartbeat` in `apps/control-plane/src/modules/executions/lifecycle.service.ts` for running `reply` turns (count of `pending` messages of its conversation; 0 otherwise)
- [X] T071 [US2] Implement `InboxService.deliver(executionId, runnerId, req)` in `apps/control-plane/src/modules/conversations/inbox.service.ts` with the 6-step algorithm of contracts/runtime-gateway.md §4, and route `POST /internal/v1/executions/:id/inbox` in `apps/control-plane/src/modules/internal-api/routes.ts` + `apps/control-plane/src/modules/internal-api/allowlist.ts` (execution token, runner must match) (passes T060)
- [X] T072 [US2] Runtime: `deliverInbox(executionId, { expectedVersion, stepIndex })` in `apps/agent-runtime/src/gateway-client/client.ts`; call it in `apps/agent-runtime/src/step-loop/step-loop.ts` after the heartbeat and before `startStep` when `inbox.pending > 0` and `bundle.execution.conversation?.kind === "reply"`, appending the returned entries; `VERSION_CONFLICT` → fail with `RUNTIME_ERROR` (passes T064)
- [X] T073 [US2] Hand-over in the terminal hook (`apps/control-plane/src/modules/conversations/turns.service.ts`): if messages are pending and the agent can run, `startReplyTurn` with all of them in the same transaction (admit after commit); otherwise `note.added continue_blocked` and keep them pending; add `POST /conversations/:id/resume` to the controller (passes T061)
- [X] T074 [US2] Implement `StopService` in `apps/control-plane/src/modules/conversations/stop.service.ts` following the lock order (R5, R6): read `active_turn_id`, lock that turn's execution row, then the conversation row, re-check the turn is still active (retry once if it changed), discard pending, emit `messages.discarded { reason: "stopped" }` and request the cancel in the same transaction through `apps/control-plane/src/modules/executions/cancel.service.ts` (add a tx-aware variant if needed; Redis signal after commit); never wait for an execution lock while holding the conversation lock; with no active turn, lock only the conversation, discard pending and return `turn: null`; add `POST /conversations/:id/stop` to the controller (passes T062, T063)
- [X] T075 [US2] Web: `apps/web/src/features/conversations/pending-chips.tsx`; Stop button and restore-to-input in `composer.tsx`; **Resume** and **Discard** (Stop, texts back to the input) buttons on `continue_blocked` notes in `note-entry.tsx`; composer enabled while replying (sends become pending); stop/resume/send-pending mutations in `api.ts`; delivered markers in `model/project.ts` (passes T066, T067)

**Checkpoint**: US1 + US2 work independently; SC-002 and SC-003 proven.

---

## Phase 5: User Story 3 — Same permissions and approvals inside the chat (Priority: P3)

**Goal**: Every conversation action obeys the same grants, policies, approvals, confinement, MCP trust, audit and redaction as a
task; approvals appear inline and in the tray; nothing typed can widen permissions; a handoff turn can never act.

**Independent Test**: Quickstart V-C3 — run the existing permission, approval-bypass and prompt-injection scenarios through a
conversation and compare with a task (100 % identical); decide an approval from the chat and from the tray.

### Tests for User Story 3 (write first, expect FAIL) ⚠️

- [X] T076 [P] [US3] Security parity suite in `tests/security/conversation-parity.test.ts` using `runScenario({ via })` from T034: every scenario that submits an execution in `tests/security/permission-matrix.test.ts`, `approval-bypass.test.ts`, `mcp-untrusted.test.ts` (MCP trust: discovered tools unusable until granted, tool descriptions grant nothing, revocation mid-run, disabled tool), `host-access.test.ts` (host confinement) and `env-fs-terminal-gateway.test.ts`, plus the prompt-injection / unknown-tool / self-grant probes (`permissions-probe`, `approval-click`) and the `host-*` scripts, produces the same outcome through a conversation as through a task (denied, held, approval requested, audited) — SC-005 (suites that never run an agent — `csrf-origin`, `env-isolation`, `env-fs-terminal`, `internal-api-allowlist`, `secret-canary` — are covered by T065 and the Polish canary task); a grant revoked while a reply runs → the next call needing it is denied (US3-AS4); an unknown tool name is denied and audited (US3-AS3)
- [X] T077 [P] [US3] Security test in `tests/security/handoff-no-tools.test.ts`: an execution with `turn_kind = 'handoff'` (seeded through the `apps/control-plane/test/helpers/scenario.ts` helper) gets an empty tool manifest, and any gateway call from it is `denied` with `HANDOFF_NO_TOOLS` ("tools are not available while writing a handoff note"), recorded and audited
- [X] T078 [P] [US3] Integration test in `apps/control-plane/test/integration/conversations-approvals.test.ts`: an approval requested during a reply has `ApprovalView.conversation = { id, title }`; conversation status `waiting_for_approval`; deciding through `POST /approvals/:id/decide` resolves it everywhere; a message sent while it waits becomes pending, does not decide it, and is delivered after resume (approved or rejected) — FR-019; expiry under the existing rules continues the reply and keeps pending messages; no conversation route can decide, create or change an approval
- [X] T079 [P] [US3] Integration test in `apps/control-plane/test/integration/conversations-audit-parity.test.ts` (SC-004): for a conversation using `chat-tool`, `chat-approval` and a denied call, every audit record tied to its turns has a matching chat entry in `GET /conversations/:id/turns` events, and zero audited actions lack one
- [X] T080 [P] [US3] Web test in `apps/web/tests/conversations/approval-entry.test.tsx`: inline approval card shows agent, resource, operation and masked parameters, Approve/Reject call the existing decide mutation, and the card resolves from an `approval.decided` event received after a tray decision
- [X] T081 [US3] E2E `test.describe("US3")` for V-C3 steps 1–4 in `tests/e2e/us90-conversations.spec.ts` (approve in the tray → card resolves in the chat, and vice versa)

### Implementation for User Story 3

- [X] T082 [P] [US3] Add `packages/testkit/scripts/chat-approval.json` (a call the test policy requires approval for, then a reply using the outcome)
- [X] T083 [US3] Fill `ApprovalView.conversation` in `apps/control-plane/src/modules/approvals/approval-view.service.ts` (join the request's execution → conversation; `null` for tasks)
- [X] T084 [US3] Gateway execution gate rule in `apps/control-plane/src/modules/gateway/gateway.service.ts`: an execution with `turn_kind = 'handoff'` → every call `denied` `HANDOFF_NO_TOOLS`, recorded and audited like any denial; and return `tools: []` for handoff turns from `LifecycleService.claim` (passes T077)
- [X] T085 [US3] Web: render `approval.requested` entries inline with `apps/web/src/features/approvals/approval-card.tsx` from `apps/web/src/features/conversations/message-list.tsx`; link to the conversation (`?open=agent:<id>&conversation=<cid>`) when `conversation` is present in `apps/web/src/features/approvals/approvals-page.tsx` and `apps/web/src/features/approvals/home-approvals.tsx` (keep every existing `data-testid` and accessible name) (passes T080, T081)

**Checkpoint**: SC-004 and SC-005 proven; NON-NEGOTIABLE Principles I and VIII hold through conversations.

---

## Phase 6: User Story 4 — Many conversations per agent, and history that stays clean (Priority: P4)

**Goal**: List, rename, archive, delete conversations; history groups tool-using replies under one conversation entry; agent
edits produce a note; deleted agents leave read-only conversations; retention removes whole conversations.

**Independent Test**: Quickstart V-C4 — three conversations ordered by activity; rename; archive; 20 plain + 2 tool messages →
exactly one history entry with 2 replies; edit instructions between replies → one-line note; delete a conversation → content gone,
audit kept; delete the agent → conversations readable, input disabled.

### Tests for User Story 4 (write first, expect FAIL) ⚠️

- [X] T086 [P] [US4] Unit tests in `packages/domain/test/conversations/agent-change.test.ts`: snapshot diff returns the changed aspects among `instructions | model | provider | tools | grants | limits` (instructions compared by hash, never values); grants change detected through `grantsDigest` without a version bump (F5); snapshots missing `agentVersion`/`grantsDigest` compare as "unknown" and produce no aspects
- [X] T087 [P] [US4] Integration test in `apps/control-plane/test/integration/conversations-manage.test.ts`: list order by `lastActivityAt` desc; `PATCH { title }` sets `titleSource: "owner"` (1–120 chars); archive hides from `?archived=false`, unarchive restores; `DELETE` refused with `409 INVALID_TRANSITION` while a turn is active or a handoff generates; `DELETE` removes every turn through `deleteExecutionData` (events, steps, tool calls, approvals, captures, blobs) then messages, events and handoffs, sets the linked conversation's `continues_from_id` / `continued_by_id` to NULL, writes one `conversation.deleted` audit record, keeps earlier audit records, emits `conversation.removed`; `DELETE /executions/:turnId` → `409 PART_OF_CONVERSATION` `context: { conversationId }`
- [X] T088 [P] [US4] Integration test in `apps/control-plane/test/integration/conversations-agent-lifecycle.test.ts`: agent instructions edited between replies → `note.added { kind: "agent_changed", aspects: ["instructions"] }` before the next `turn.started`, no values in the payload; a grant change → aspect `grants`; a running turn keeps its starting configuration **also across a resume**: edit instructions and add a tool while the turn waits for an approval, approve → the `continue` claim still carries the starting instructions and tool list, and a tool removed meanwhile is absent from the manifest and denied by the gateway (R13); permissions reduced after a tool-using reply → its past tool entries stay visible, the next call follows the current grants (edge case); disabled agent → sends refused `AGENT_DISABLED` while the last reply finishes; agent soft-deleted → active turns cancelled, pending discarded (`messages.discarded { reason: "agent_deleted" }`), `conversation.closed`, detail `status: "closed"`, send/create → `AGENT_DELETED`, list and detail still readable
- [X] T089 [P] [US4] Integration test in `apps/control-plane/test/integration/conversations-history.test.ts`: `GET /history` merges tasks (unchanged `ExecutionSummary`) and conversations newest first; a conversation appears only with `toolTurns ≥ 1`, `sortAt = lastToolTurnAt`, `replies` = tool-using replies only, newest first, max 20; cursor pagination never splits an item; `agentId`/`from`/`to` filters; SC-007: 20 plain + 2 tool-using messages add exactly one conversation item with 2 replies and no other item
- [X] T090 [P] [US4] Integration test in `apps/control-plane/test/integration/conversations-retention.test.ts`: per-execution retention skips turns; a conversation with `last_activity_at + retention_execution_days < now` and no active turn is removed whole through the delete path; one with recent activity keeps all turns; visual/model capture retention still applies per capture
- [X] T091 [P] [US4] Web tests in `apps/web/tests/conversations/conversation-list.test.tsx` (rename, archived toggle, delete asks for confirmation, closed conversation input disabled with "This agent was deleted", messages discarded by the agent's deletion shown with their text as "Not delivered: the agent was deleted") and `apps/web/tests/conversations/history-conversations.test.tsx` (history renders conversation items expanding to their replies, each linking to the execution page)
- [X] T092 [US4] E2E `test.describe("US4")` for V-C4 steps 1–6 in `tests/e2e/us90-conversations.spec.ts`

### Implementation for User Story 4

- [X] T093 [P] [US4] Implement `diffAgentSnapshots(prev, next)` in `packages/domain/src/conversations/agent-change.ts` (passes T086)
- [X] T094 [US4] Compute `agentVersion` and `grantsDigest` (sha-256 of the agent's live grants: target, capabilities, restrictions) in the snapshot built by `apps/control-plane/src/modules/executions/submission-core.ts`; tasks get them too (optional fields, no behaviour change); for turns also store `turnConfig: { instructions, modelSettings, toolKeys }` (tool keys resolved for the agent at creation); `apps/control-plane/src/modules/executions/execution-mapper.ts` never returns `turnConfig` (size accepted, data-model)
- [X] T095 [US4] Use the frozen configuration for turns in `LifecycleService.claim` (`apps/control-plane/src/modules/executions/lifecycle.service.ts`): for rows with `agentSnapshot.turnConfig`, every claim (`start` and `continue`) takes instructions and model settings from it and filters the resolved tool manifest to `toolKeys` (never adds a tool); agent memory stays live; the gateway still authorizes against current assignments and grants; tasks unchanged (passes T088)
- [X] T096 [US4] In `TurnsService.startReplyTurn` (`apps/control-plane/src/modules/conversations/turns.service.ts`), compare the new snapshot with the previous reply turn's and append `note.added agent_changed` before `turn.started` when aspects differ (FR-020)
- [X] T097 [US4] Rename/archive/delete in `apps/control-plane/src/modules/conversations/conversations.service.ts` + `PATCH` / `DELETE /conversations/:id` in the controller (delete per research R12, locking the conversation's (terminal) turn rows before the conversation row (R6), using `deleteExecutionData` from `apps/control-plane/src/modules/executions/delete.service.ts`, then `conversation.deleted` audit and `conversation.removed`); `PART_OF_CONVERSATION` for turns in `delete.service.ts` (passes T087)
- [X] T098 [US4] Agent deletion/disable without an import cycle: `apps/control-plane/src/modules/agents/agents.service.ts` exposes `onAgentDeleted((tx, agentId) => Promise<void>)`, called in the soft-delete transaction after the existing `cancelActiveForAgent`; `apps/control-plane/src/modules/conversations/conversations.module.ts` registers the handler that discards pending messages of the agent's conversations (`messages.discarded agent_deleted`) and emits `conversation.closed` (agents never imports conversations); derive `canSend`/`status: "closed"` in `conversations-query.service.ts` (passes T088)
- [X] T099 [US4] New history module `apps/control-plane/src/modules/history/history.module.ts`, `history.controller.ts`, `history.service.ts` (`GET /history` union query per research R11; register in `app.module.ts`; OpenAPI regenerated) (passes T089)
- [X] T100 [US4] Conversation retention in `apps/control-plane/src/modules/conversations/retention.ts`, registered through a new `registerRetentionPass(fn)` on `apps/control-plane/src/modules/executions/retention.service.ts`, whose `runRetention` skips executions with `conversation_id IS NOT NULL` and then runs the registered passes (executions never imports conversations) (passes T090)
- [X] T101 [US4] Web management UI: rename / archive / delete (HeroUI Modal confirmation verified against docs/MCP) in `apps/web/src/features/conversations/conversation-view.tsx` header and `conversation-list.tsx` ("Show archived" toggle); closed state disables the composer with the explanation; agent-changed note text "The agent changed: <aspects>" in `note-entry.tsx`; messages in `messages.discarded { reason: "agent_deleted" }` rendered with their text as "Not delivered: the agent was deleted" via `model/project.ts` and `message-list.tsx` (FR-021) (passes T091)
- [X] T102 [US4] Web history: switch `apps/web/src/features/history/api.ts` and `history-page.tsx` to `GET /history`, render conversation items expanding to their tool-using replies (each opens the execution page), show "Part of conversation <title>" with a link on `apps/web/src/features/executions/execution-page.tsx` when `conversation` is present; the dashboard is not changed (its contract stays tasks only, research R11) (keep every existing `data-testid`; `tests/e2e/us6-history.spec.ts` and `us7-dashboard.spec.ts` stay green unchanged) (passes T091, T092)

**Checkpoint**: SC-007 proven; history clean; agent edits/deletion handled.

---

## Phase 7: User Story 5 — Long conversations without losing the thread (Priority: P5)

**Goal**: Context/cost meter with the effective model window; suggestion at 60 %; owner-reviewed handoff note seeds a linked new
conversation; refusal past the window; provider "too long" errors handled; no silent compaction.

**Independent Test**: Quickstart V-C5 — `scripted-small` + `script:chat-long`: meter + suggestion at ≥ 60 %, within 5 pp of the
reported usage; accept → note → edit → confirm → linked new conversation seeded with the edited note; past the window → refused,
text kept; `scripted-nowindow` + `script:chat-too-long` → tokens-only meter and the same refusal from the provider error.

### Tests for User Story 5 (write first, expect FAIL) ⚠️

- [X] T103 [P] [US5] Unit tests in `packages/domain/test/conversations/handoff-machine.test.ts` and `handoff-prompt.test.ts`: only `generating→ready|failed|cancelled`, `ready→confirmed|cancelled`, manual created as `ready` (empty draft), retry = new row; the fixed prompt covers what was done and why, decisions and rejected options, open problems, next steps, the state of any machine or folder in use, "plain text, ≤ 1,500 words", "do not call tools"; `HANDOFF_TASK_TEXT` = "Write a handoff note for a new conversation"
- [X] T104 [P] [US5] Integration test in `apps/control-plane/test/integration/conversations-context.test.ts`: agent on `scripted-small` with `chat-long` → after every reply step `meter.share` is within 5 percentage points of the scripted reported usage / 2,000 (SC-008), `suggestHandoff` true from 0.60 while replies still run; a send with `used + estimate ≥ limitTokens` → `409 CONTEXT_WINDOW_EXCEEDED` `context: { usedTokens, windowTokens, limitTokens, estimateTokens }` and nothing stored; agent on `scripted-nowindow` → `windowTokens: null`, `share: null`, no suggestion; `chat-too-long` → turn failed before any assistant entry is marked `excluded_from_context`, `turn.rejected { messageIds, code }` emitted, later claims exclude it; `costUsd` / `costPartial` include handoff turns; in-reply overflow (FR-028): the `chat-long` turn whose first step's long text pushes the second request past the `scripted-small` window → the scripted provider rejects, the turn fails `CONTEXT_WINDOW_EXCEEDED` after an assistant entry, stays in the context (sealed), `context_tokens = max(previous, limitTokens)` so `meter.share ≥ 1` (`limitTokens = window` for `scripted-small`) and the next send is refused with `CONTEXT_WINDOW_EXCEEDED`; a turn that ends with pending messages whose texts would not fit → no new turn, `note.added continue_blocked { code: "CONTEXT_WINDOW_EXCEEDED" }`, messages kept pending, Resume refused with the same code, Stop returns their texts; a new conversation whose agent instructions alone exceed the window → first step rejected → `turn.rejected`, text restored; `meter.measuredModelId` equals the model that produced the usage and stays the old one after the agent's model is changed until the next reply
- [X] T105 [P] [US5] Integration test in `apps/control-plane/test/integration/conversations-handoff.test.ts`: `POST /conversations/:id/handoffs { mode: "agent" }` → `202 Handoff` `generating`, a `handoff` turn with empty tools whose transcript = conversation context + the handoff prompt; completion → `ready` with `draft` (script `handoff` text), `handoff.changed` events (no `draft` while generating); confirm `{ note }` → `201` new conversation with `seedNote` = edited note (redacted), `continuesFrom`/`continuedBy` set both ways, `note.added handoff_to/handoff_from`, `conversation.created { continuesFromId }`; the new conversation's first turn claim starts with the seed entry "Handoff note from the previous conversation (written by you, reviewed by the owner):" + note; the old conversation's context and turns are unchanged in every path (handoff turn never sealed into it); failure → `failed`, retry creates a new row; cancel → `cancelled` and the turn cancelled; `mode: "manual"` → `ready` with empty draft, confirm makes no model call; `409 INVALID_TRANSITION` while a reply turn or another generation is active; confirm only from `ready`; the handoff turn's `executions.task` = `HANDOFF_TASK_TEXT`; while `generating`, `POST …/messages` → `409 INVALID_TRANSITION` ("The agent is writing a handoff note. Wait for it or cancel it.") with nothing stored and detail `canSend: false`; sends work again once the handoff is `ready`, `failed` or `cancelled`
- [X] T106 [P] [US5] Unit test in `apps/control-plane/test/unit/openai-compatible-window-probe.test.ts` (R10): Ollama detected via `{origin}/api/version` → window = loaded model's `context_length` from `/api/ps` (`runtime_probe`); not loaded → `num_ctx` from `POST /api/show` `parameters` (`runtime_probe`); otherwise 4,096 (`assumed_default`); never the trained `…context_length` from `/api/show`; non-Ollama server → `null`; requests go only to the configured base URL with its credential through the existing verifier HTTP helper
- [X] T107 [P] [US5] Runtime integration test in `apps/agent-runtime/test/integration/step-loop-window-guard.test.ts` (research R9, contracts/runtime-gateway.md §5): a turn bundle with `model.contextWindowSource = "assumed_default"`, window 4,096, no calibration and a transcript whose `ceil(chars / 3)` reaches `floor(0.90 × 4,096)` → the StepLoop never calls the engine and finishes failed `CONTEXT_WINDOW_EXCEEDED` with `details.estimateTokens`; the same with source `runtime_probe`; with `model.tokensPerChar = 0.25` the same transcript is sent until `ceil(chars × 0.25)` reaches the limit; after a step, the ratio `inputTokens / promptChars` observed on that step is used for the next one; every turn `StepCompletion` carries `promptChars`; source `provider` or an unknown window → the engine is called (provider rejection path); a task bundle (no `conversation`, no window) → no guard
- [X] T108 [P] [US5] Web tests in `apps/web/tests/conversations/context-meter.test.tsx` (share as %, tokens only when the window is unknown, "≈" for `assumed_default`, "some costs unknown" when `costPartial`, suggestion at `suggestHandoff`) and `apps/web/tests/conversations/handoff-dialog.test.tsx` (generate → edit → confirm; cancel; failed → retry or "Write it myself"; `CONTEXT_WINDOW_EXCEEDED` refusal offers the handoff and keeps the text; `turn.rejected` restores the texts to the input; note rendered as plain text, never HTML); the meter says "measured with <model>" when `measuredModelId` differs from the agent's current model; while a handoff generates the composer shows "The agent is writing a handoff note. Wait for it or cancel it." and keeps the typed text; the bar marks `limitTokens` when it differs from the window ("limit: 90 % of the probed window, the rest is kept for the reply"); a `continue_blocked` note with `CONTEXT_WINDOW_EXCEEDED` offers "Continue in a new conversation" and **Discard**
- [X] T109 [US5] E2E `test.describe("US5")` for V-C5 steps 1–6 in `tests/e2e/us90-conversations.spec.ts` (step 7 is the opt-in live Ollama check, run by hand)

### Implementation for User Story 5

- [X] T110 [P] [US5] Add `packages/testkit/scripts/chat-long.json` (`usage: "transcript"` replies that grow toward the window; a last turn with two steps whose first long text pushes the second request past the window; script-level `handoff` text) and `packages/testkit/scripts/chat-too-long.json` (non-retryable `CONTEXT_WINDOW_EXCEEDED` error on the first step)
- [X] T111 [P] [US5] Implement `packages/domain/src/conversations/handoff-machine.ts` and `packages/domain/src/conversations/handoff-prompt.ts` (prompt + `HANDOFF_TASK_TEXT`) (passes T103)
- [X] T112 [US5] Effective-window probe in `apps/control-plane/src/modules/providers/verifiers/openai-compatible.verifier.ts` with `context_window_source` persisted by `model-catalog.service.ts`; debounced (60 s) re-probe after a reply step of a conversation whose window source is `assumed_default`, triggered from `turns.service.ts` (passes T106)
- [X] T113 [US5] In-reply window guard: `LifecycleService.claim` (`apps/control-plane/src/modules/executions/lifecycle.service.ts`) fills `model.contextWindow` and `model.contextWindowSource` from the catalog entry of the turn's model and `model.tokensPerChar` from `conversations.tokens_per_char` for turns (absent for tasks); `apps/agent-runtime/src/step-loop/step-loop.ts` reports `promptChars` in every turn `StepCompletion` (and `LifecycleService.completeStep` stores `conversations.tokens_per_char = inputTokens / promptChars` for reply turns) and, after the inbox delivery and before `startStep`, applies `promptGuard` from `packages/domain/src/conversations/context.ts` to `chars(system + tools + transcript)` with the ratio observed on its previous step, else the claimed one, else `1/3`, and, when it blocks, finishes failed with non-retryable `CONTEXT_WINDOW_EXCEEDED` and `details: { estimateTokens }` without calling the engine (passes T107)
- [X] T114 [US5] Send refusal in `apps/control-plane/src/modules/conversations/conversations.service.ts`: `shouldRefuse(meter, estimateMessageTokens(text))` against `limitTokens` → `409 CONTEXT_WINDOW_EXCEEDED` before storing anything (FR-028); the hand-over and Resume in `apps/control-plane/src/modules/conversations/turns.service.ts` apply the same check to all pending texts together and, when refused, add `note.added continue_blocked { code: "CONTEXT_WINDOW_EXCEEDED" }` and keep them pending (research R4) (passes T104)
- [X] T115 [US5] Provider "too long" path in the terminal hook (`turns.service.ts`): a reply failed with `CONTEXT_WINDOW_EXCEEDED` before any assistant entry → `excluded_from_context = true`, `turn.rejected { turnId, messageIds, code }`, no hand-over of its starting messages (the UI restores them); claim (T045) already skips excluded turns; a reply failed with `CONTEXT_WINDOW_EXCEEDED` **after** an assistant entry stays in the context (sealed as usual) and sets `context_tokens = max(context_tokens, limitTokens)` when the limit is known, with `meter.changed`, so the next send is refused (passes T104)
- [X] T116 [US5] Implement `HandoffService` in `apps/control-plane/src/modules/conversations/handoff.service.ts` + controller routes (`POST /conversations/:id/handoffs`, `GET …/handoffs/:handoffId`, `POST …/confirm`, `POST …/cancel`): handoff turn via the submission core (`turn_kind = 'handoff'`, `executions.task` = `HANDOFF_TASK_TEXT`, initial entry = handoff prompt; same refusals as a send except `CONTEXT_WINDOW_EXCEEDED`); terminal hook branch for handoff turns (completed → `ready` + `draft` ≤ 20,000 chars redacted; other states → `failed` / `cancelled`; never sealed into the conversation); confirm creates the new conversation with `seed_note`, links and events; delete refusal while `generating`; send refusal while `generating` in `conversations.service.ts` (`409 INVALID_TRANSITION`, nothing stored) and `canSend: false` with that reason in `conversations-query.service.ts`; handoff cancel locks the handoff turn's execution before the conversation (R6) (passes T105)
- [X] T117 [US5] Prepend the seed-note entry ("Handoff note from the previous conversation (written by you, reviewed by the owner):" + note) to a seeded conversation's model context in `LifecycleService.claim` (`apps/control-plane/src/modules/executions/lifecycle.service.ts`); the scripted factory skips it when selecting the script (T027)
- [X] T118 [US5] Web: `apps/web/src/features/conversations/context-meter.tsx` (meter + suggestion "Continue in a new conversation") in the view header and `apps/web/src/features/conversations/handoff-dialog.tsx` (HeroUI Modal + TextArea verified against docs/MCP; generate / edit / confirm / cancel / retry / "Write it myself"); refusal offer and the handoff-generating reason in `composer.tsx`; "measured with <model>" label and the limit marker in `context-meter.tsx`; handoff offer + **Discard** on a `continue_blocked` note with `CONTEXT_WINDOW_EXCEEDED` in `note-entry.tsx`; restore texts on `turn.rejected` (passes T108, T109)

**Checkpoint**: SC-008 proven; no silent truncation, including Ollama's.

---

## Phase 8: User Story 6 — A conversation survives interruptions (Priority: P6)

**Goal**: After a restart, cancel, failure or limit, the conversation stays at its last consistent checkpoint, shows what
happened, never re-runs an action, keeps pending messages, and continues on the next message.

**Independent Test**: Quickstart V-C6 — kill runtime + control plane during a `chat-multistep` tool call with one pending message;
restart → turn "interrupted", call "outcome unknown" not re-run, no half entry, pending message starts the next reply which sees
`OUTCOME_UNKNOWN`; hit a step limit → next send starts a reply with fresh limits and the full conversation.

### Tests for User Story 6 (write first, expect FAIL) ⚠️

- [X] T119 [P] [US6] Integration test in `apps/control-plane/test/integration/conversations-recovery.test.ts` (SC-006, 20 runs): stop the fake runtime and restart the control plane during a tool call with one pending message → recovery marks the turn `interrupted` and the invocation `outcome_unknown` without re-executing it; the turn transcript is sealed with `OUTCOME_UNKNOWN` (no assistant tool call without a result, no half entry); the pending message is still pending after restart and then starts the next reply, whose step passes `requireInTranscript: ["OUTCOME_UNKNOWN"]`; no tool invocation executes twice
- [X] T120 [P] [US6] Integration test in `apps/control-plane/test/integration/conversations-limits.test.ts`: a reply that hits its step, time or spend limit ends `failed LIMIT_REACHED` with `turn.ended { error }`; the next send starts a reply with fresh limits whose claim transcript holds the full conversation (sealed limited turn included)
- [X] T121 [P] [US6] Web test in `apps/web/tests/conversations/interruption.test.ts`: `turn.ended` with `interrupted` / `cancelled` / `failed` renders the interruption entry with its reason, the in-flight tool entry shows "outcome unknown", and pending chips survive a reload of the detail
- [X] T122 [US6] E2E `test.describe("US6")` for V-C6 step 2 (limit, then continue) in `tests/e2e/us90-conversations.spec.ts` (the restart case is covered by T119)

### Implementation for User Story 6

- [X] T123 [US6] Make recovery hand over pending messages in `apps/control-plane/src/modules/executions/recovery.service.ts`: the terminal hook runs inside the boot recovery transaction for interrupted turns, and the next turn it creates is admitted after commit once the scheduler is ready (no dispatch lost when recovery runs before any runner is connected) (passes T119, T120)
- [X] T124 [US6] Web interruption rendering: interruption/limit reasons in `apps/web/src/features/conversations/note-entry.tsx` and "outcome unknown" state in `tool-entry.tsx`, mapped in `model/project.ts` (passes T121, T122)

**Checkpoint**: All six stories work independently; SC-006 proven.

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: Accessibility, secrets, performance, documentation, full gate run.

- [X] T125 [P] E2E `test.describe("V-C7 accessibility")` in `tests/e2e/us90-conversations.spec.ts`: keyboard-only create, send (Enter), newline (Shift+Enter), expand a tool entry, approve inline, Stop, rename, delete; axe in light and dark themes with 0 serious violations; reduced motion respected (SC-010, FR-033)
- [X] T126 [P] Update the placeholder assertion at `tests/e2e/redesign/machine-panel.spec.ts:68` (`toContainText("coming soon")`) to assert the conversation list ("New conversation") inside `data-testid="agent-conversation"`; run `pnpm test:e2e:redesign` green
- [X] T127 [P] Extend `tests/security/secret-canary.test.ts` (SC-011, FR-036): canary secrets placed in provider keys, environment tokens, MCP credentials and the passphrase never appear in `conversations`, `conversation_messages`, `conversation_events`, `conversation_handoffs` rows, `/conversations*` and `/history` responses, `conversation:*` and `conversations` WS frames, handoff drafts/notes, or logs
- [X] T128 [P] Perf check `tests/perf/conversation-overhead.test.ts` (SC-001): with the scripted provider and no delay, platform overhead of a plain reply (send → reply visible on the topic minus model time) p95 ≤ 1 s over ≥ 50 sends
- [X] T129 [P] Write `docs/adr/0009-agent-conversations.md` (turn = execution; injection at the step boundary through `/inbox`; in-transaction terminal hook; deferred all-or-nothing leases; no compaction; effective-window probing; frozen turn configuration; in-reply window guard with calibrated tokens per char and the 90 % limit; lock order execution → conversation; registries instead of module cycles; sends refused while a handoff generates; alternatives from research.md)
- [X] T130 [P] Update `docs/architecture.md` (conversations module, topics, history union) and `docs/operations.md` (conversation retention, Ollama effective window, the 4,096 default and the 90 % send limit, `RUN_OLLAMA_TESTS`)
- [X] T131 Run every gate in quickstart.md (typecheck, lint, depcruise, unit, `conversations` integration, contracts, security, secrets, `pnpm test:e2e` incl. unchanged us1–us9, `pnpm test:e2e:redesign`, perf, opt-in Ollama) and record date, commands and results in the "Validation log" of `specs/003-agent-conversations/quickstart.md`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: none.
- **Foundational (Phase 2)**: depends on Setup; **blocks every story**. Inside it: contracts (T010–T015) and domain (T016–T019)
  first; schema + migration (T020–T022) before the execution core (T029–T032); engine fix (T023–T025) and scripted provider
  (T026–T028) are independent of the database work.
- **US1 (Phase 3)**: depends on Foundational. MVP.
- **US2 (Phase 4)**: depends on US1 (send path, `startReplyTurn`, terminal hook, live hook).
- **US3 (Phase 5)**: depends on US1; independent of US2 except T078's "message sent while an approval waits" case, which needs
  the US2 pending path (run US3 after US2, or mark that case pending until US2 lands).
- **US4 (Phase 6)**: depends on US1 (and US2 for "pending discarded when the agent is deleted"); the frozen-config claim (T095)
  needs the snapshot `turnConfig` (T094).
- **US5 (Phase 7)**: depends on US1; the handoff gateway deny rule comes from US3 (T084); the in-reply window guard (T113)
  builds on the claim/finish contracts (T015), `promptGuard` (T019) and the scripted window emulation (T026–T027).
- **US6 (Phase 8)**: depends on US1 + US2 (pending hand-over across recovery).
- **Polish (Phase 9)**: depends on every story it covers.

### Story completion order

```text
Setup → Foundational → US1 (MVP) → US2 → US3 → US4 → US5 → US6 → Polish
                                     └──► US3 / US4 / US5 can proceed in parallel after US2 if staffed
```

### Within each story

- Tests first (must FAIL), then scripts/domain → services → controller/routes → web.
- `turns.service.ts`, `conversations.service.ts`, `conversations.controller.ts`, `lifecycle.service.ts` and
  `tests/e2e/us90-conversations.spec.ts` are touched by several stories: never two tasks on the same file at the same time.

---

## Parallel Examples

### Foundational

```text
T004, T005, T006, T007, T008, T009       (all tests, different files)
T010, T011, T012, T013, T014, T015       (contracts, different files)
T016, T017, T018, T019                   (domain, different files)
T023 → T024, T025 | T026 → T027 | T028   (engine and scripted streams in parallel with T020 → T021 → T022)
```

### User Story 1

```text
Tests:  T035, T036, T037, T038, T039, T040, T041, T042
Then:   T043 | T044 | T045 | T049        (different files)
        T046 → T047 → T050 → T051 → T052 (conversations module, sequential)
Web:    T053 | T054 → T055 → T056 → T057 → T058 → T059
```

### User Story 2

```text
Tests:  T060, T061, T062, T063, T064, T065, T066
Then:   T068 | T070 | T072               (testkit, lifecycle, runtime)
        T069 → T071 → T073 → T074        (control plane)
Web:    T075, then E2E T067
```

### User Story 3

```text
Tests:  T076, T077, T078, T079, T080
Then:   T082 | T083 | T084, then T085, then E2E T081
```

### User Story 4

```text
Tests:  T086, T087, T088, T089, T090, T091
Then:   T093 | T094 | T099 | T100, then T095 | (T096 → T097 → T098), then T101 | T102, then E2E T092
```

### User Story 5

```text
Tests:  T103, T104, T105, T106, T107, T108
Then:   T110 | T111 | T112 | T113, then T114 → T115 → T116 → T117, then T118, then E2E T109
```

### User Story 6

```text
Tests:  T119, T120, T121
Then:   T123 | T124, then E2E T122
```

### Polish

```text
T125, T126, T127, T128, T129, T130 in parallel; T131 last
```

---

## Implementation Strategy

### MVP first (User Story 1)

1. Phase 1 Setup → Phase 2 Foundational (includes the R16 engine fix that also repairs tasks on local models).
2. Phase 3 US1.
3. **Stop and validate**: quickstart V-C1 + `pnpm test:e2e` us1–us9 unchanged. The owner can chat and let the agent act; while
   a reply runs, sending is refused until US2.

### Incremental delivery

1. US2 → harness-like feel (pending + Stop). Validate V-C2 (SC-002, SC-003).
2. US3 → security parity. Validate V-C3 (SC-004, SC-005). Required before the feature is used day to day.
3. US4 → many conversations + clean history. Validate V-C4 (SC-007).
4. US5 → meter and handoff. Validate V-C5 (SC-008), including a live Ollama window check.
5. US6 → interruption proof. Validate V-C6 (SC-006).
6. Polish → V-C7, SC-001, SC-011, docs, full gate run and validation log.

Each step ends with every earlier story's tests still green.

---

## Notes

- [P] = different files and no dependency on an incomplete task.
- Verify each test fails before implementing; commit after each task or logical group.
- Local only: no hosted-provider key anywhere; every behaviour runs offline with the scripted provider; Ollama checks are opt-in.
- Stop at any checkpoint to validate a story independently.
