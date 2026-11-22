# Data Model: Agent Conversations (feature 003)

**Spec**: [spec.md](./spec.md) · **Research**: [research.md](./research.md) · **Migration**: `apps/control-plane/drizzle/0009_003_conversations.sql`
(Drizzle schema in `apps/control-plane/src/infra/db/schema/conversations.ts`; shared enums in `packages/contracts`.)

Conventions from feature 001 apply: UUIDv7 ids, `timestamptz`, schema `nexus`, check constraints for enums, text stored
**redacted** (registry + pattern redactor) before insert, insert-only tables guarded by the existing immutability trigger
function, persisted JSON validated by zod on read and write (Principle V).

## Overview

```text
agents 1 ─── * conversations 1 ─── * conversation_messages        (owner messages; also the pending queue)
                    │  1 ─── * conversation_events                (insert-only, seq per conversation; topic conversation:<id>)
                    │  1 ─── * conversation_handoffs ──► conversations (new one)
                    │  1 ─── * executions (turns: reply | handoff)
                    │                 └── transcript_entries, execution_events, execution_steps, tool_invocations, … (unchanged)
                    └── continues_from_id / continued_by_id ──► conversations
```

The **model context** of a conversation = `seed_note` (if any) + the `transcript_entries` of its sealed `reply` turns ordered by
`turn_number` (turns with `excluded_from_context = true` and all `handoff` turns are skipped) + the running turn's own entries.
Nothing else is sent to the model; nothing is summarised or dropped (FR-028).

---

## New table `conversations`

| Column | Type | Rules |
|---|---|---|
| `id` | uuid PK | UUIDv7 |
| `owner_id` | uuid → `local_users` ON DELETE CASCADE | single owner |
| `agent_id` | uuid → `agents` ON DELETE RESTRICT | agents are soft-deleted; the conversation stays readable (FR-021) |
| `title` | text | 1–120 chars after trim; auto = first 60 chars of the first message (whitespace collapsed, `…` if cut) (FR-002) |
| `title_source` | text | `auto` \| `owner` |
| `seed_note` | text NULL | handoff note that starts this conversation, ≤ 20,000 chars, redacted |
| `continues_from_id` | uuid NULL → `conversations` ON DELETE SET NULL | handoff link (FR-027) |
| `continued_by_id` | uuid NULL → `conversations` ON DELETE SET NULL | handoff link, other direction |
| `active_turn_id` | uuid NULL → `executions` ON DELETE SET NULL | at most one non-terminal turn (FR-011); set/cleared only under row lock |
| `next_turn_number` | int, default 1 | allocated under row lock |
| `context_tokens` | int, default 0 | last reply step: `input + cacheRead + output` as reported (R9) |
| `context_model_id` | text NULL | model that produced `context_tokens` |
| `tokens_per_char` | numeric(8,6) NULL | provider-reported `inputTokens / promptChars` of the last reply step; calibrates the runtime window guard (R9) |
| `cost_usd` | numeric(12,6), default 0 | sum of turn costs (reply + handoff) |
| `cost_partial` | boolean, default false | a turn had an unknown price |
| `tool_turns` | int, default 0 | reply turns with ≥ 1 tool invocation (history, SC-007) |
| `last_tool_turn_at` | timestamptz NULL | history ordering |
| `last_seq` | bigint, default 0 | gap-free allocator for `conversation_events` (row lock) |
| `created_at` / `last_activity_at` | timestamptz | `last_activity_at` = latest message accepted or turn ended (list order, retention) |
| `archived_at` | timestamptz NULL | archive/unarchive (FR-003) |

Indexes: `(owner_id, agent_id, last_activity_at DESC)`; `(owner_id, last_tool_turn_at DESC) WHERE tool_turns > 0`;
`(last_activity_at)` for retention. Checks: title length, `title_source` enum, `seed_note` length, `context_tokens ≥ 0`,
`tool_turns ≥ 0`, `continues_from_id <> id`.

**Derived (not stored)**:

| Field | Rule |
|---|---|
| `status` | `closed` if the agent is soft-deleted; else `replying` if `active_turn_id` is a turn in `queued/initializing/running/paused`; `waiting_for_approval` if that turn is; else `idle` |
| `canSend` + `sendBlockedReason` | `false` with `AGENT_DELETED` / `AGENT_DISABLED` / other submission codes, `PENDING_QUEUE_FULL` when 10 messages are pending, or `INVALID_TRANSITION` while a handoff is `generating` (R17) |
| `meter` | `{ usedTokens, windowTokens \| null, windowSource, limitTokens \| null, share \| null, suggestHandoff, costUsd, costPartial, measuredModelId \| null }` (R9, R10); `limitTokens` = `floor(0.90 × window)` for `runtime_probe` / `assumed_default`, `window` for `provider`, `null` when unknown; `share = used / window`; `measuredModelId` = `context_model_id` |

## New table `conversation_messages`

Owner messages. A message that starts a turn is inserted already `delivered`; one sent while a turn is active is `pending`.

| Column | Type | Rules |
|---|---|---|
| `id` | uuid PK | |
| `conversation_id` | uuid → `conversations` ON DELETE CASCADE | |
| `ordinal` | int | 1, 2, … per conversation, allocated under the conversation lock; acceptance order = delivery order |
| `client_message_id` | uuid | idempotency key from the client; UNIQUE `(conversation_id, client_message_id)` (R6) |
| `text` | text | 1–20,000 chars after trim, redacted (same limit as a task, FR edge case) |
| `status` | text | `pending` \| `delivered` \| `discarded` |
| `turn_id` | uuid NULL → `executions` ON DELETE CASCADE | the turn it was delivered to; a delivered message goes with its turn (`delivered ⇒ turn_id NOT NULL` could not survive SET NULL) |
| `delivered_step_index` | int NULL | NULL = it started the turn; n = injected before step n (FR-013) |
| `created_at`, `delivered_at`, `discarded_at` | timestamptz | |

Checks: `status='pending' ⇒ turn_id IS NULL AND delivered_at IS NULL`; `status='delivered' ⇒ turn_id IS NOT NULL AND
delivered_at IS NOT NULL`; `status='discarded' ⇒ discarded_at IS NOT NULL`. UNIQUE `(conversation_id, ordinal)`. Partial index
`(conversation_id, ordinal) WHERE status = 'pending'`. The cap of 10 pending (FR-015) is enforced under the conversation lock.

**State machine** (pure, `packages/domain/src/conversations/message-machine.ts`):

```text
(new, no active turn) ─────────────────────► delivered   (starts a turn)
(new, active turn) ──► pending ──► delivered  (injected at a step boundary, or starts the next turn)
                          └──────► discarded  (Stop, agent deleted)
```

No other transition; `delivered` and `discarded` are final.

## New table `conversation_events` (insert-only)

Same shape and guarantees as `execution_events` (UPDATE rejected by trigger; gap-free `seq` via `conversations.last_seq`;
written in the same transaction as the change it describes; published to `conversation:<id>` after commit).

| Column | Type | Rules |
|---|---|---|
| `id` | uuid PK | |
| `conversation_id` | uuid → `conversations` ON DELETE CASCADE | |
| `seq` | bigint | > 0, UNIQUE `(conversation_id, seq)` |
| `type` | text | catalog in [contracts/websocket-protocol.md](./contracts/websocket-protocol.md) |
| `at` | timestamptz | |
| `actor` | text | `user` \| `platform` \| `agent` |
| `turn_id` | uuid NULL | |
| `payload` | jsonb | zod-validated per type, redacted |

## New table `conversation_handoffs`

| Column | Type | Rules |
|---|---|---|
| `id` | uuid PK | |
| `from_conversation_id` | uuid → `conversations` ON DELETE CASCADE | |
| `mode` | text | `agent` (generated by a handoff turn) \| `manual` (owner writes it) |
| `turn_id` | uuid NULL → `executions` ON DELETE SET NULL | the `handoff` turn (mode `agent`) |
| `status` | text | `generating` \| `ready` \| `failed` \| `cancelled` \| `confirmed` |
| `draft` | text NULL | agent output, ≤ 20,000 chars, redacted |
| `error` | jsonb NULL | `{ code, message }` |
| `to_conversation_id` | uuid NULL → `conversations` ON DELETE SET NULL | set on confirm |
| `created_at`, `decided_at` | timestamptz | |

Partial UNIQUE `(from_conversation_id) WHERE status = 'generating'` (one generation at a time).

```text
generating ──► ready ──► confirmed
     │           └─────► cancelled
     ├──► failed     (retry = new row)
     └──► cancelled  (owner cancels; the handoff turn is cancelled)
manual: created directly as ready (empty draft)
```

## Changed table `executions`

| Column | Type | Rules |
|---|---|---|
| `conversation_id` | uuid NULL → `conversations` ON DELETE RESTRICT | NULL for tasks; conversation deletion removes turns first (R12) |
| `turn_number` | int NULL | UNIQUE `(conversation_id, turn_number)` |
| `turn_kind` | text NULL | `reply` \| `handoff` |
| `lease_mode` | text NOT NULL default `upfront` | `upfront` (tasks, unchanged) \| `deferred` (turns, R7) |
| `excluded_from_context` | boolean NOT NULL default false | a reply rejected by the provider as too long before any model output (R9/edge case) |

Checks: `(conversation_id IS NULL) = (turn_number IS NULL) = (turn_kind IS NULL)`; `turn_kind IS NOT NULL ⇒ lease_mode =
'deferred'`. Index `(conversation_id, turn_number)`.

`agent_snapshot` (JSON `AgentSnapshot`) gains optional `agentVersion: number` and `grantsDigest: string` (R13). Older rows
without them compare as "unknown" and never produce a note. Turns (never tasks) also store `turnConfig: { instructions: string;
modelSettings: ModelSettings; toolKeys: string[] }`, taken at turn creation; every claim of the turn (start and `continue`)
uses it, and the tool manifest is the current resolution filtered to `toolKeys` (R13). Accepted trade-off: the instructions
(≤ 100,000 chars) are copied into every turn's snapshot (single local user); `turnConfig` is never returned by any API
(`execution-mapper.ts` strips it).

The execution state machine, `transcript_entries`, `execution_steps`, `tool_invocations`, `approval_requests` are **unchanged**.
The `tool.held` reason enum gains `resource_in_use` (R7).

## Changed table `model_catalog_entries`

| Column | Type | Rules |
|---|---|---|
| `context_window_source` | text NULL | `provider` \| `runtime_probe` \| `assumed_default`; NULL when `context_window` is NULL (R10) |

---

## Turn lifecycle (orchestration on top of the unchanged execution FSM)

```text
send (no active turn) ──► create reply turn [queued, lease_mode=deferred] ──► … running …
                                   │                                               │
send (active turn) ──► pending ────┼── inbox at step boundary (R3) ◄───────────────┤
                                   │                                               ▼
                                   │                       terminal (completed | failed | cancelled | interrupted)
                                   │                               │  in the same transaction (R4):
                                   │                               │  1 seal transcript (synthetic results for unanswered calls)
                                   │                               │  2 clear active_turn_id, update meter/cost/tool_turns/last_activity
                                   └──── pending left? ◄───────────┘  3 if pending and agent can run → next reply turn with all pending
                                                                         else note continue_blocked (pending kept; discarded if agent deleted)
```

Rules:

- A reply turn's starting transcript = model context (above) + one `user` entry per starting message.
- `handoff` turns: transcript = model context + the handoff prompt entry; tool manifest empty; gateway denies every tool call;
  never sealed into the conversation; on completion the result becomes the handoff `draft` (status `ready`), on failure `failed`.
- A reply turn that fails with `CONTEXT_WINDOW_EXCEEDED` before any assistant entry is marked `excluded_from_context = true`;
  its starting messages are reported back (`turn.rejected`) so the UI restores their text.
- Agent change note (R13) is appended before the turn's `turn.started` event when its snapshot differs from the previous reply turn.
- A send while no turn is active but messages are pending (after `continue_blocked`) starts one reply turn with all pending
  messages plus the new one, oldest first (same as Resume).
- A reply turn that fails with `CONTEXT_WINDOW_EXCEEDED` after an assistant entry (in-reply guard or provider rejection, R9)
  stays in the context, sealed like any turn; `context_tokens` becomes `max(context_tokens, limitTokens)` when the limit is
  known, so the next send is refused.
- The hand-over (and Resume) runs the send checks including the context refusal (all pending texts estimated together); a
  refusal leaves the messages pending with `note.added continue_blocked { code: "CONTEXT_WINDOW_EXCEEDED" }`. Stop with no
  active turn discards them and returns their texts.
- Messages discarded because the agent was deleted stay visible in the chat as "not delivered" (FR-021).
- `handoff` turns: `executions.task` = `HANDOFF_TASK_TEXT` ("Write a handoff note for a new conversation"); sends to the
  conversation are refused while one generates (R17).
- **Lock order** (every transaction): execution row(s) before the conversation row (R6).

## Validation rules (by requirement)

| Rule | Where | Requirement |
|---|---|---|
| Message text 1–20,000 chars after trim; empty/whitespace not sent | zod (contracts) + DB check | edge case |
| ≤ 10 pending per conversation | service under lock + domain constant `MAX_PENDING_MESSAGES` | FR-015 |
| One non-terminal turn per conversation | `active_turn_id` under lock | FR-011 |
| Submission checks identical to tasks + `AGENT_DELETED` | shared submission core + `validateSubmission` | FR-010, FR-021 |
| Context refusal `used + estimate ≥ limitTokens` (sends, hand-over, Resume) | domain `context.ts` | FR-028 |
| Suggest handoff at `share ≥ 0.60` | domain `context.ts` | FR-026 |
| Delete refused while a turn is active or a handoff generates | service | FR-023 |
| Send refused while a handoff generates | service | R17, edge case |
| Model request not sent when its calibrated estimate (`chars × tokensPerChar`) ≥ `limitTokens` of a `runtime_probe` / `assumed_default` window | runtime guard + domain `context.ts` | FR-028 |
| Title 1–120 chars | zod + DB check | FR-002 |
| Handoff note ≤ 20,000 chars | zod + DB check | FR-027 |
| All stored text redacted; secrets never in payloads | redaction on insert; canary tests | FR-036 |

## Retention and deletion

- `runRetention` skips executions with `conversation_id IS NOT NULL`; it removes a whole conversation when
  `last_activity_at + retention_execution_days < now` and it has no active turn (FR-024).
- Deleting a conversation: each turn through `deleteExecutionData`; then the conversation row (messages, events, handoffs cascade);
  `continues_from_id/continued_by_id` of the linked conversation set NULL; audit `conversation.deleted` (FR-023).
- Audit records keep `execution_id` / target ids without FK, so they survive.

## Migration `0009_003_conversations.sql`

Additive only: new tables, new nullable columns, `lease_mode` with default `upfront`, `context_window_source`, immutability
trigger on `conversation_events`, check constraints. No data rewrite; existing executions become `upfront` tasks. Reversible by
dropping the new objects (no existing column changes meaning). The two circular foreign keys (`conversations.active_turn_id` →
`executions`, `executions.conversation_id` → `conversations`) are added with `ALTER TABLE … ADD CONSTRAINT` after both tables
and columns exist.
