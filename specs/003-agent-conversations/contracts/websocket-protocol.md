# Contract: WebSocket additions (feature 003)

**Transport, envelope, auth, ping, close codes, backfill rules**: unchanged from
[001 websocket-protocol.md](../../001-nexus-agent-os/contracts/websocket-protocol.md). **Schemas**:
`packages/contracts/src/ws/envelope.ts` (topics), `packages/contracts/src/ws/conversation-events.ts` (new catalog),
`packages/contracts/src/ws/events.ts` (one new execution event, one enum value).

## Topics

| Topic | Snapshot on subscribe | Live traffic | Backfill |
|---|---|---|---|
| `conversation:<uuid>` (new) | — | conversation events, each with `seq` | `afterSeq` like `execution:<id>` (persisted `conversation_events`, page 500, then `backfill_complete`) |
| `conversations` (new, static) | — | `conversation.summary_changed { conversation: ConversationSummary }`, `conversation.removed { conversationId, agentId }` | none (lists refetch on reconnect) |
| `execution:<uuid>` (existing) | — | unchanged; the chat subscribes to the **active turn** | unchanged |
| `executions` (existing) | tasks only | `execution.summary_changed` / `execution.removed` for **tasks only** (turns are no longer published here) | — |
| `approvals` (existing) | unchanged | approval views carry `conversation` (additive) | — |

`TopicSchema` gains `z.templateLiteral(["conversation:", z.uuid()])` and the static `conversations`. Subscribing to another
owner's conversation answers `error NOT_FOUND` (same rule as executions). The 200-subscription cap is unchanged.

## Conversation event catalog (`conversation:<id>`)

Envelope fields as execution events: `{ id, conversationId, seq, type, at, actor, turnId?, payload }`. All text is redacted.

| Type | Actor | Payload | Emitted when |
|---|---|---|---|
| `conversation.created` | user | `{ title, agentId, continuesFromId? }` | create / handoff confirm |
| `conversation.updated` | user | `{ title?, titleSource?, archived? }` | rename / archive / unarchive |
| `message.accepted` | user | `{ messageId, ordinal, text, status: "delivered" \| "pending" }` | a send is stored |
| `message.delivered` | platform | `{ messageIds[], turnId, stepIndex: number \| null }` | injected (R3) or starting a turn |
| `messages.discarded` | user \| platform | `{ messageIds[], reason: "stopped" \| "agent_deleted" }` | Stop / agent deleted |
| `turn.started` | platform | `{ turnId, turnNumber, kind: "reply" \| "handoff" }` | turn created |
| `turn.ended` | platform | `{ turnId, state, usedTools, error?: { code, message } }` | terminal hook (R4) |
| `turn.rejected` | platform | `{ turnId, messageIds[], code: "CONTEXT_WINDOW_EXCEEDED" }` | provider said too long before any output; UI restores the texts |
| `note.added` | platform | `{ kind: "agent_changed", aspects: Array<"instructions"\|"model"\|"provider"\|"tools"\|"grants"\|"limits"> }` · `{ kind: "continue_blocked", code, message }` · `{ kind: "handoff_to", conversationId, title }` · `{ kind: "handoff_from", conversationId, title }` | see data-model |
| `meter.changed` | platform | `ContextMeter` | after each reply step completion and each turn end |
| `handoff.changed` | platform \| user | `Handoff` (without `draft` when `generating`) | any handoff status change |
| `conversation.closed` | platform | `{ reason: "agent_deleted" }` | agent soft-deleted |

Interruption and stop are visible through `turn.ended` (`state: interrupted | cancelled`) plus the turn's own execution events
(`tool.outcome_unknown`, `execution.error`), so no separate note type is needed.

## Execution event catalog changes (`execution:<id>`)

- New: `conversation.message_delivered` — actor `user`, payload `{ messageId, ordinal, text, stepIndex: number | null }`; written
  in the same transaction as the transcript append (start of turn or inbox delivery), so the turn's own timeline shows where each
  owner message entered (FR-013).
- `tool.held.reason` gains `resource_in_use` (deferred lease busy, R7).

## Client rules (web)

1. Open a conversation: `GET /conversations/:id` + `GET …/turns?limit=10`; subscribe `conversation:<id>` with `afterSeq =
   detail.lastSeq`; if `activeTurn`, subscribe `execution:<activeTurn.id>` with `afterSeq` = that turn's `lastSeq`.
2. On `turn.started`: subscribe to the new turn's execution topic with `afterSeq: 0`; on `turn.ended`: refetch that turn
   (`GET …/turns?before=<n+1>&limit=1`) and unsubscribe its execution topic.
3. On reconnect: resubscribe both with the last seen `seq` (no loss, FR-032). Deduplicate by `seq`.
4. Multi-tab: same as today (`BroadcastChannel` shared object rule from spec 002) for list invalidation only; each tab keeps its
   own subscriptions.
