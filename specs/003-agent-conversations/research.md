# Research: Agent Conversations (feature 003)

**Spec**: [spec.md](./spec.md) · **Design**: [docs/superpowers/specs/2026-11-18-agent-conversations-design.md](../../docs/superpowers/specs/2026-11-18-agent-conversations-design.md)
**Date**: 2026-11-18

The design (approach C: chained turns + injection at the next step boundary) is approved. The items below are what the design
left to the builder, plus three findings from reading the code that change the plan (R3, R7, R16). No new runtime dependency is
introduced; every decision reuses the stack of feature 001 (NestJS 11, Drizzle 0.45, Zod 4, BullMQ, React 19, HeroUI v3).

## Findings from the code (2026-11-18)

| # | Finding | Evidence | Consequence |
|---|---|---|---|
| F1 | The OpenAI-compatible engine sends NEXUS transcript blocks (`tool_call`, `tool_result`) to the provider unchanged. A local Ollama 0.40.15 answers `400 {"error":{"message":"invalid message format"}}` to such a request. | `apps/agent-runtime/src/engine/openai-compatible/openai-compatible-engine.ts` (`content: message.content`); probe against `127.0.0.1:11434/v1/chat/completions` | Any model step after a tool call fails on local models today. A conversation replays earlier tool calls on **every** later turn, so this must be fixed first (R16). |
| F2 | Exclusive resources in an execution's scope are leased **at admission**, for the whole execution (`LeaseSchedulerService.admit`, `LeasesService.holdsAll` is a claim precondition). | `apps/control-plane/src/modules/leases/*` | A plain "hi" to an agent granted a busy desktop would wait for that desktop, and every turn would hold it. Conflicts with the anti-goal and SC-001. Turns need deferred leasing (R7). |
| F3 | Ollama reports the trained window in `/api/show` (`qwen2.context_length: 32768`) but runs the model with a smaller one (`/api/ps` → `context_length: 4096`) and silently truncates longer prompts instead of failing. | Probe of the local Ollama | Using the advertised window would let Ollama drop the start of a conversation without telling anyone, which FR-028 forbids. The window must be the effective one, or a conservative value (R10). |
| F4 | Transcripts are per execution (`transcript_entries`, append-only, versioned), the claim already ships the whole transcript, and the scripted engine resumes a script by counting assistant entries. | `lifecycle.service.ts` `claim`, `engine/factory.ts` | A conversation's model context can be the concatenation of its turns' transcripts with no copying (R1); the scripted provider continues a conversation-wide script for free (R15). |
| F5 | `agents.version` increases on every PATCH, but tool assignments and grants change in other tables. | `agents.service.ts` | The "agent changed" note (FR-020) must compare snapshots, not only the version (R13). |

---

## R1. Where the conversation lives (storage shape)

- **Decision**: A `conversations` row is the container (title, agent, times, archived flag, links, active turn, meter
  counters). The **model context** of a conversation is not stored twice: it is the optional handoff seed note followed by the
  transcripts of its *sealed* reply turns, in turn order (`transcript_entries` of each turn execution, unchanged table). Owner
  messages are rows of a new `conversation_messages` table (`pending → delivered | discarded`), which is also the pending
  queue. Conversation-level facts (message accepted/delivered/discarded, turn started/ended, notes, meter, rename/archive,
  handoff progress) go to an insert-only `conversation_events` log with a gap-free sequence, like `execution_events`.
- **Rationale**: Reuses the append-only, versioned, crash-safe checkpoint that already exists (Principle VI) and the claim path
  that already returns a full transcript. No O(n²) copying of history into every turn. One source of truth for what the model
  saw: exactly the turns' transcripts.
- **Alternatives considered**: (a) A separate `conversation_transcript` table copied into each turn: double storage and two
  sources that can disagree. (b) Copy the whole conversation into each new turn's `transcript_entries`: quadratic storage for
  long chats. (c) One long execution (design option B): rejected in the design for blast radius.

## R2. A turn is an execution

- **Decision**: Each reply is an `executions` row with new nullable columns `conversation_id`, `turn_number`, `turn_kind`
  (`reply` | `handoff`) and `lease_mode` (`upfront` | `deferred`). It is created by the same submission core as a task
  (`validateSubmission`, agent snapshot, limits from the agent, redaction, `execution.submitted` audit with
  `details.conversationId`), extracted from `ExecutionsService.submit` into a shared function; the task endpoint keeps calling it
  unchanged (FR-034). The turn's own transcript starts with the owner message(s) it answers; `executions.task` holds the first
  of them (redacted, ≤ 20,000 chars) so existing views stay meaningful.
- **Rationale**: Limits, approvals, cancellation, recovery, audit and the event log apply per turn with no new code path
  (FR-007). Chat-only turns are still real executions, as decided in the design; they are only hidden from history (R11).
- **Alternatives considered**: A lighter "chat call" outside executions for tool-less replies: needs a router to decide up front
  (forbidden by FR-006) and a second model-calling path to secure.

## R3. Delivering messages sent while a turn runs (injection)

- **Decision**:
  - The heartbeat response gains `inbox: { pending: number }` (additive, default 0).
  - A new internal route `POST /internal/v1/executions/:id/inbox` `{ expectedVersion, stepIndex }` delivers, **in one
    transaction**: lock the execution and its conversation, take every `pending` message oldest first, append them to the
    turn's transcript as one `user` entry per message, mark them `delivered` (turn id, step index), emit
    `conversation.message_delivered` on the execution stream and `message.delivered` on the conversation stream, and return
    `{ version, entries }`. A version mismatch answers `409 VERSION_CONFLICT` and delivers nothing.
  - The `StepLoop` calls it after the heartbeat and before `startStep` whenever `inbox.pending > 0` (so after the previous step's
    tool results are appended, before the next model request). The route is valid only for `reply` turns that are `running`
    with this runner.
- **Rationale**: Exactly-once and in order by construction (SC-002): the delivery and the transcript append are one commit; a
  runner that dies after the commit leaves the messages in the durable transcript, never lost and never delivered twice. The
  heartbeat is already called before every step, so the common case (nothing pending) costs no extra round trip.
- **Alternatives considered**: (a) Put the message texts in the heartbeat response and let the runtime append them: two commits
  (append + acknowledge) and a window to duplicate or lose. (b) Redis pub/sub to the runner: not durable. (c) Cancel and restart
  the turn on each message: violates FR-012.

## R4. What happens when a turn ends

- **Decision**: `LifecycleService` gains an in-transaction terminal hook registry (same pattern as `onLeasesReleased`). The
  conversations module registers one that, for rows with a `conversation_id`, in the **same transaction** as the terminal state:
  1. **Seals** the turn transcript: if it ends with an assistant entry whose tool calls have no results, it appends one `tool`
     entry with a synthetic result per call, derived from the invocation's final status (`CANCELLED`, `OUTCOME_UNKNOWN: the
     platform stopped while this ran; it was not run again`, `DENIED: …`, `NOT_RUN`). The conversation's model context therefore
     never contains a call without its outcome (FR-029).
  2. Clears `conversations.active_turn_id`, updates `last_activity_at`, the meter counters and `turn_used_tools`.
  3. If messages are still `pending`: checks the agent can run (same validation as a send). If yes, creates the next reply turn
     with **all** pending messages as its starting user entries (oldest first), sets it active, and admits it after commit. If
     no (agent disabled, deleted, misconfigured), leaves them pending (discards them when the agent is deleted) and appends a
     `note.added` (`continue_blocked`, with the reason). A **Resume** action retries. A new send in that state does the same as
     Resume and adds the new message after the pending ones, so delivery stays oldest first (FR-013, FR-014). The "can run"
     check includes the context refusal of R9 (all pending texts estimated together): when they would not fit, the note is
     `continue_blocked` with `CONTEXT_WINDOW_EXCEEDED`, and the chat offers the handoff (R17) or discarding them (Stop with no
     active turn returns their texts, R5).
  The hook runs for every terminal path (`finish`, cancel, limit, recovery `interrupted`), so FR-014 and FR-029 hold
  everywhere.
- **Rationale**: Atomic hand-over means there is never a moment with pending messages, no active turn and nobody to start one.
  Starting with all pending messages is equivalent to "the oldest starts, the others follow in order" and avoids an empty extra
  step.
- **Alternatives considered**: A poller that looks for conversations with pending messages and no active turn: adds latency
  and a second place that starts turns.

## R5. Stop

- **Decision**: `POST /conversations/:id/stop` follows the lock order of R6: it reads `active_turn_id`, locks that turn's
  execution row, then the conversation row (re-checking that the turn is still the active one), marks every `pending` message
  `discarded`, emits `messages.discarded` with their ids and requests the cancel in the same transaction through the existing
  cancel path (`CancelService`; fast Redis signal sent after commit + authoritative heartbeat, 5 s target, gateway refuses new
  calls once `cancel_requested_at` is set). The response returns the discarded
  texts in order; the web joins them with blank lines into the input box. A message sent after Stop but before the turn ends is
  accepted as pending and starts the next turn normally. Stop is also valid with no active turn (for example after
  `continue_blocked`): it discards the pending messages and returns their texts, with `turn: null`.
- **Rationale**: Reuses the proven cancel path (SC-003). Discarding first, under the conversation lock, means the terminal hook
  finds nothing to continue with.
- **Alternatives considered**: Keep pending messages after Stop: rejected in the design (the owner usually changed their mind).

## R6. One running turn per conversation; idempotent sends

- **Decision**: `conversations.active_turn_id` is set and cleared only under `SELECT … FOR UPDATE` of the conversation row. A send
  carries a client-generated `clientMessageId` (UUID); `(conversation_id, client_message_id)` is unique, and a repeated send
  returns the original outcome. Pending messages are capped at 10 (`409 PENDING_QUEUE_FULL`, nothing stored).
- **Lock order** (every code path): execution row(s) first, then the conversation row; no transaction waits for an execution
  lock while it holds a conversation lock. The terminal hook, `/inbox`, `completeStep`, Stop, handoff cancel and agent deletion
  lock the execution first; sends, resume and handoff creation lock only the conversation (they insert new executions and never
  wait for existing ones); conversation deletion locks its (terminal) turns first. Opposite orders would deadlock when Stop
  races the end of a reply.
- **Rationale**: Two tabs or a retried request never start two turns or duplicate a message (FR-011, US2-AS5).
- **Alternatives considered**: Advisory locks: invisible in the schema; a partial unique index on running turns cannot express
  "at most one non-terminal execution per conversation" across states cheaply.

## R7. Leases for turns (deferred, all-or-nothing)

- **Decision**: Reply and handoff turns are created with `lease_mode = 'deferred'`: admission does **not** lease exclusive
  resources; the claim does not require them. The first gateway call of the turn that targets an exclusive resource acquires,
  all-or-nothing and in id order (the existing `tryAcquire`), **every** exclusive resource of the turn's scope. If any is busy,
  the call answers `held` with the new reason `resource_in_use` and the turn suspends exactly as for today's holds; the lease
  scheduler tick, which already promotes waiting executions when leases are released, also retries deferred turns in request
  order and enqueues their `continue`. The user's existing wait limit applies (`RESOURCE_UNAVAILABLE` failure, shown in the chat).
  Tasks keep `upfront`.
- **Rationale**: A chat-only turn holds nothing and never waits for a desktop (anti-goal, SC-001). Taking all exclusive
  resources at once, in a fixed order, keeps today's deadlock freedom.
- **Alternatives considered**: (a) Upfront leasing like tasks: a "hi" waits behind any task on the same desktop. (b) Per-resource
  lazy leasing: two turns can each hold one desktop and wait for the other (deadlock).

## R8. Agent can't run, deleted or disabled

- **Decision**: A send runs the same checks as a task submission before anything is stored (`AGENT_DISABLED`,
  `AGENT_MISCONFIGURED`, `PROVIDER_CREDENTIAL_MISSING`, `MODEL_UNAVAILABLE`, `PERMISSION_MISSING`), plus `AGENT_DELETED` for a
  soft-deleted agent. These are checked even when the message would only be queued, so a disabled agent refuses new messages
  while its last reply finishes (FR-021). Deleting an agent cancels its active turns (existing `cancelActiveForAgent`) and
  discards their pending messages; the conversations stay readable, `GET` returns `closed: { reason: "agent_deleted" }`.
- **Rationale**: Same reason, same wording as a task (FR-010). Nothing starts that the platform would have to fail later.

## R9. Context meter

- **Decision**:
  - **Used** = provider-reported usage of the conversation's most recent completed reply step:
    `inputTokens + (cacheReadTokens ?? 0) + outputTokens`, stored on `conversations.context_tokens` by `completeStep` (reply
    turns only). It is exactly what the provider counted, so the meter matches the provider (SC-008) after every step.
  - **Window** = the catalog `context_window` of the model the next reply would use (the agent's current model), with its source
    (R10). Unknown → `null`.
  - **Next message estimate** = `ceil(chars / 4) + 8` tokens (only used for the refusal check before sending).
  - **Suggest a new conversation** when `used / window ≥ 0.60` (domain constant `HANDOFF_SUGGEST_SHARE`).
  - **Limit** = the point from which sends are refused and model requests are not sent: `floor(0.90 × window)` for windows whose
    source is `runtime_probe` or `assumed_default` (providers that truncate silently: the 10 % keeps room for the reply and
    for estimation error), `window` for source `provider`, `null` when the window is unknown (`PROMPT_GUARD_SHARE = 0.90`).
    The meter's `share` stays `used / window` (exact, SC-008); the UI marks the limit on the bar.
  - **Refuse** a send when the limit is known and `used + estimate ≥ limit` (`409 CONTEXT_WINDOW_EXCEEDED`, text stays in the input).
  - **Cost** = sum of the turns' `usage.estCostUsd` (handoff turns included), kept on `conversations.cost_usd`; when any turn had an
    unknown price the meter shows the known part and "some costs unknown".
  - **Inside a reply** (FR-028): the send check above only sees the last step; a reply's own work (long answers, tool results,
    instructions on a first message) grows the next request, and Ollama truncates silently (F3). For conversation turns the
    claim bundle carries the model window, its source and the conversation's calibration `tokensPerChar`. Before each model
    request, when the window source is `runtime_probe` or `assumed_default`, the StepLoop estimates the prompt as
    `ceil(chars(system + tools + transcript) × tokensPerChar)` and, when the estimate reaches the limit, does not send it: the
    turn fails with non-retryable `CONTEXT_WINDOW_EXCEEDED` and `details.estimateTokens`. Providers with a `provider` window
    reject too-long prompts themselves (Anthropic; the scripted provider emulates it) and the engine maps that to the same
    code. Tasks are unchanged.
  - **Calibration**: each step reports `promptChars` (chars of system + tools + transcript sent); for reply turns the control
    plane stores `tokens_per_char = inputTokens / promptChars` of the last step on the conversation, and the claim passes it.
    Within a claim the StepLoop uses the ratio observed on its previous step. With no measurement yet it uses
    `DEFAULT_TOKENS_PER_CHAR = 1/3` (conservative). So the guard and the meter count in the same provider-reported tokens and
    the guard fires where the meter shows the limit, not earlier.
  - **After such a failure**: a failure before any assistant entry is `turn.rejected` (texts restored, R9 edge case); a later
    one keeps the turn in the context (sealed like any turn) and sets `context_tokens = max(context_tokens, limit)` when the
    limit is known, so the meter shows the conversation at its limit and the next send is refused with the handoff offer
    (unknown window: the provider's own error keeps answering with `turn.rejected`).
  - The meter reports `measuredModelId` (the model that produced `usedTokens`); when the agent's model changed since, the UI
    says the figure was measured with the previous model until the next reply refreshes it.
  - Pure functions in `packages/domain/src/conversations/context.ts`, unit-tested.
- **Rationale**: Uses only numbers the provider reported; no tokenizer dependency; the only estimate is a short new message.
- **Alternatives considered**: A local tokenizer (tiktoken/model-specific): new dependency, wrong for many local models. Summing
  per-message estimates: drifts from the provider's real count.

## R10. Learning the context window per provider and model

- **Decision**: The catalog's existing `model_catalog_entries.context_window` stays the single place, plus a new
  `context_window_source` (`provider` | `runtime_probe` | `assumed_default`).
  - **Anthropic**: `max_input_tokens` from the models endpoint (already stored) → `provider`.
  - **Scripted**: the verifier reports three models: `scripted-1` (32,768), `scripted-small` (2,000) and `scripted-nowindow`
    (unknown) → `provider`.
  - **OpenAI-compatible**: the verifier keeps `GET {baseUrl}/models`; then, best effort, if `{origin}/api/version` answers like
    Ollama: the window is the loaded model's `context_length` from `GET {origin}/api/ps` (`runtime_probe`); when the model is not
    loaded, `num_ctx` from `POST {origin}/api/show` `parameters` (`runtime_probe`); otherwise Ollama's default of **4,096**
    (`assumed_default`), never the larger trained `…context_length` from `/api/show`. The probe runs at catalog refresh and,
    debounced (60 s), after a reply step of a conversation whose window source is `assumed_default`. Other OpenAI-compatible
    servers: unknown → `null`.
  - The meter shows "≈" next to an `assumed_default` window.
  - All probes go only to the provider base URL the owner configured, with its credential, through the existing verifier HTTP
    helper (no new egress).
- **Rationale**: F3: the effective window is what matters; when unsure, a smaller window makes the platform suggest a handoff and
  refuse earlier, which is safe; a larger one lets Ollama drop context silently, which FR-028 forbids.
- **Alternatives considered**: (a) Trust `/api/show` trained length: silent truncation. (b) An owner-entered window per model:
  extra UI the spec does not ask for; can be added later on the Models panel. (c) Sending `num_ctx` per request: not supported by
  Ollama's OpenAI-compatible endpoint.

## R11. Execution history grouping

- **Decision**:
  - New `GET /history` returns one merged, cursor-paginated list of `{ kind: "execution" }` items (tasks, exactly as today's
    `ExecutionSummary`) and `{ kind: "conversation" }` items (title, agent, number of tool-using replies, cost, last tool-using
    reply time), newest first. A conversation is listed once it has at least one **tool-using reply**: a reply turn with at least
    one `tool_invocations` row (any outcome, including denied). Plain chat turns never appear (FR-009, FR-022, SC-007).
  - `GET /executions` gets a `kind` query (`task` default, `all`): existing callers see only tasks, unchanged. The
    `executions` topic snapshot and `execution.summary_changed` deltas cover tasks only; turn changes go to the conversation topics.
  - The conversation history entry expands to its tool-using replies; each opens the normal execution page.
  - The approvals tray, audit trail and dashboard keep working on executions; approval views gain an optional
    `conversation: { id, title } | null` so the tray links into the chat. Dashboard (contract unchanged): `active`, `recent`,
    `last24h` and `successRate24h` stay tasks only; spend totals include turns; `recentEvents` includes events of reply turns
    only for `tool.*` and `approval.*` types, so agent actions stay visible without flooding the feed with chat.
- **Rationale**: Grouping is a server concern (pagination must not split a conversation); tasks keep their exact contract.
- **Alternatives considered**: Client-side grouping of `GET /executions` pages: splits groups across pages and still lists chat
  turns before filtering.

## R12. Retention and deletion

- **Decision**:
  - **Delete a conversation** (`DELETE /conversations/:id`, confirmation in the UI): refused (`409 INVALID_TRANSITION`) while a
    turn is active or a handoff is generating; otherwise every turn goes through the existing `deleteExecutionData` (events,
    steps, tool calls, approvals, captures, blobs), then the conversation and its messages/events/handoffs are deleted, the other
    side of any handoff link is set to null, and one `conversation.deleted` audit record is written. Existing audit records stay
    (no FK). `DELETE /executions/:id` on a turn answers `409 PART_OF_CONVERSATION`.
  - **Retention**: turns of a conversation are skipped by per-execution retention; instead a conversation whose
    `last_activity_at + retention_execution_days` has passed is removed whole by the same `runRetention` pass (FR-024). Visual and
    model captures keep their own deadlines; an expired one shows "expired" in the chat as on the execution page.
- **Rationale**: A conversation is never left with holes in its model context; deletion reuses the blob-safe path.
- **Alternatives considered**: Per-turn retention: would remove the middle of a living conversation and break its replay.

## R13. "The agent changed" note

- **Decision**: `AgentSnapshot` (JSON on `executions.agent_snapshot`) gains `agentVersion` and `grantsDigest` (sha-256 of the
  agent's live grants: target, capabilities, restrictions). When a reply turn is created, its snapshot is compared with the
  previous reply turn's; if any of instructions hash, provider, model, tool keys, limits or grants differ, a `note.added`
  (`agent_changed`, with the list of changed aspects, no values) is appended before the turn starts.
- **Frozen turn configuration** (edge case "agent edited while a reply runs"): today's claim re-reads the agent's instructions,
  model settings and tools on **every** claim, including the `continue` claim after an approval or a hold
  (`lifecycle.service.ts` `claim`), and deferred leases (R7) make such resumes common for turns. A turn's snapshot therefore
  also stores `turnConfig: { instructions, modelSettings, toolKeys }`, taken when the turn is created, and every claim of a
  turn uses it: instructions and model settings from `turnConfig`, tool manifest = the current resolution **filtered** to
  `toolKeys` (a tool removed meanwhile disappears; one added meanwhile waits for the next reply). This never widens authority:
  the gateway still checks current assignments and grants on every call, so a revocation applies at the next call (US3-AS4).
  Agent memory stays live. Tasks keep today's behaviour (FR-034).
- **Rationale**: Covers changes that do not bump `agents.version` (F5); lists *what* changed without leaking instructions;
  freezing at creation makes the note and the configuration the turn really uses the same thing.

## R14. Realtime and the chat projection

- **Decision**:
  - New topics: `conversation:<uuid>` (conversation events with `seq`, backfill via `afterSeq`, same mechanics as
    `execution:<id>`) and static `conversations` (`conversation.summary_changed` / `conversation.removed` deltas for the lists).
  - The chat is rendered from: `GET /conversations/:id` (detail, meter, pending messages, active turn), `GET
    /conversations/:id/turns?before=&limit=` (each turn with its **chat-relevant** execution events, newest turns first, so long
    chats load lazily), the `conversation:<id>` topic, and the existing `execution:<turnId>` topic for the active turn. A pure
    client projector (`features/conversations/model/project.ts`) maps events to entries (owner message, agent text, tool entry,
    approval card, note), reusing the monitor's tool-entry rendering and `features/approvals/approval-card.tsx`.
  - Owner messages delivered mid-turn are visible in the right place because their delivery is an event in the turn's own
    execution stream (`conversation.message_delivered`, R3).
  - After a reconnect the client resubscribes with its last seen `seq` on both topics (FR-032).
- **Rationale**: Reuses the event log, backfill and timeline code; one ordering authority per turn (execution `seq`).
- **Alternatives considered**: Copying every execution event into the conversation log: double writes and two orders to keep
  consistent.

## R15. Scripted provider for conversations (FR-035)

- **Decision** (details in [contracts/scripted-provider.md](./contracts/scripted-provider.md)):
  - Script selection reads the **first user text block of the full transcript that starts with `script:<name>`** (for a task
    that is the task, so tasks are unchanged; a handoff seed entry is skipped); a conversation therefore keeps one script across
    turns, and the existing "skip assistant entries" rule continues it.
  - New per-turn fields: `text` placeholders `{{lastUser}}` and `{{userCount}}` (proves the agent saw earlier/injected messages),
    `requireInTranscript: string[]` (fails the step if a string is missing from the sent transcript), `usage: "transcript"`
    (reports `ceil(chars/4)` input tokens of the sent transcript, for meter tests), `error.retryable` (to simulate a
    non-retryable `CONTEXT_WINDOW_EXCEEDED`), and a script-level `handoff` text returned for handoff turns.
  - Window per model id (R10). Delays already exist for cancel/injection timing.
  - New scripts in `packages/testkit/scripts/`: `chat-basic`, `chat-tool`, `chat-multistep`, `chat-approval`, `chat-long`,
    `chat-too-long`.
- **Rationale**: Every story is testable offline and deterministically (constitution X, local-only constraint).

## R16. Provider message mapping (prerequisite)

- **Decision**: The OpenAI-compatible engine maps the provider-neutral transcript to the OpenAI chat format: assistant text +
  `tool_calls[{ id, type: "function", function: { name: encoded, arguments: JSON } }]`; each `tool_result` becomes a `role:
  "tool"` message with `tool_call_id` and text content (images as a text placeholder plus, when supported, an `image_url` part
  on a following user message); `opaque` blocks are dropped; adjacent user entries are merged. A 400 whose message matches
  context-length wording (`context length`, `too long`, `exceeds the available context`, `maximum context`) maps to non-retryable
  `CONTEXT_WINDOW_EXCEEDED`. Covered by unit tests of the mapping and an opt-in live test against the local Ollama. The
  Anthropic-direct and Mastra engines get the same unit tests; any mapping gap found there is fixed in the same task (no live key
  available, see the local-only constraint).
- **Rationale**: F1: without it, every reply after the first tool call fails on local models, in tasks and conversations alike.

## R17. Handoff note

- **Decision**:
  - `POST /conversations/:id/handoffs` creates a `handoff` turn: an execution of the same agent whose transcript is the
    conversation's model context plus one user entry with the fixed handoff prompt (`packages/domain/src/conversations/
    handoff-prompt.ts`: what was done and why, decisions and rejected options, open problems, next steps, the state of any
    machine or folder in use; plain text, ≤ 1,500 words; "do not call tools"). Its tool manifest is **empty** and the gateway
    **denies** any tool call from a handoff turn (`denied`, reason "tools are not available while writing a handoff note",
    audited), so a confused or manipulated model cannot act.
  - Its transcript is **never** sealed into the conversation; the old conversation is unchanged whatever happens (edge case).
  - The result is stored as the draft of a `conversation_handoffs` row; the owner edits it (≤ 20,000 chars) and confirms
    (`POST …/handoffs/:hid/confirm { note }`), which creates the new conversation with `seed_note` = the edited note (redacted),
    `continues_from_id`, and sets `continued_by_id` on the old one. Generation can be cancelled (existing cancel); failure keeps the
    old conversation unchanged and offers retry or "write it myself" (confirm with a hand-written note, no model call).
  - The new conversation's model context starts with one user entry: "Handoff note from the previous conversation (written by
    you, reviewed by the owner):" + the note.
  - The handoff turn's `executions.task` is the fixed text `HANDOFF_TASK_TEXT` = "Write a handoff note for a new conversation".
  - While a handoff generates, sends to the conversation are refused (`409 INVALID_TRANSITION`, "The agent is writing a handoff
    note. Wait for it or cancel it.", text stays in the input): a reply started meanwhile would change the context the note
    describes. Once the handoff is `ready`, `failed` or `cancelled`, sends work again (the old conversation stays usable).
- **Rationale**: Owner-reviewed, explicit continuity (no silent compaction); zero new authority.

## R18. UI placement

- **Decision**: The reserved section of `features/workspace/side/agent-card.tsx` becomes the agent's conversation list (newest
  activity first, "New conversation", archived toggle). Opening one switches the agent card to a **Conversation** tab
  (`features/conversations/conversation-view.tsx`) that can widen the side panel ("Expand"); the open conversation is in the URL
  (`?open=agent:<id>&conversation=<cid>`) through the existing `open-param.ts`. Components: header (title, rename, archive,
  delete, meter, handoff suggestion), message list (`role="log"`, entries, collapsible tool entries, inline approval cards, live
  view/capture links, notes), pending chips, composer (`textarea`, Enter sends, Shift+Enter newline, Stop button, refusal
  messages). HeroUI v3 components already in use (Button, TextArea, Disclosure/Accordion, Modal) are re-verified against the
  HeroUI docs/MCP before use (constitution, Frontend Design System).
- **Rationale**: Keeps the canvas-first workspace of spec 002; no new route needed, deep-linkable.

## Dependencies

No new dependency. Re-used: `@heroui/react` (v3, Apache-2.0), `@tanstack/react-query`, `@tanstack/react-router`, `zod` 4,
`drizzle-orm` 0.45, `bullmq`. License and maintenance were verified in 001's register (research.md of 001) and are unchanged.

## Residual risks

- Runner concurrency is shared with tasks; a chat turn can queue behind long tasks when all runner slots are busy. Shown as
  "queued" in the chat; the setting stays as today.
- A model may decide to repeat an action whose earlier outcome was unknown; the platform never re-runs it by itself (FR-030), but
  a new request goes through the normal gateway and approvals.
- Context windows of non-Ollama OpenAI-compatible servers stay unknown; for them the window is enforced only by the server's
  "too long" error (spec assumption).
