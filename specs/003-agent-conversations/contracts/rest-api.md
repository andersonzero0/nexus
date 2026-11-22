# Contract: REST API additions (feature 003)

**Base, auth, CSRF, errors, pagination, confirmation**: unchanged from
[001 rest-api.md](../../001-nexus-agent-os/contracts/rest-api.md). **Schemas**: zod 4 in
`packages/contracts/src/rest/conversations.ts` and `packages/contracts/src/rest/history.ts`; OpenAPI regenerated.
Every change to existing schemas is **additive** (new optional fields, new query values with the old default).

## New error codes

| Code | HTTP | When |
|---|---|---|
| `AGENT_DELETED` | 409 | send/create on a conversation whose agent was deleted (FR-021) |
| `PENDING_QUEUE_FULL` | 409 | 10 messages already pending (FR-015); `context: { pending: 10 }` |
| `CONTEXT_WINDOW_EXCEEDED` | 409 | the message would not fit the model window (FR-028); `context: { usedTokens, windowTokens, limitTokens, estimateTokens }` |
| `PART_OF_CONVERSATION` | 409 | `DELETE /executions/:id` on a conversation turn; `context: { conversationId }` |

Existing codes reused with the same meaning and wording as a task submission: `AGENT_DISABLED`, `AGENT_MISCONFIGURED`,
`PROVIDER_CREDENTIAL_MISSING`, `MODEL_UNAVAILABLE`, `PERMISSION_MISSING` (FR-010), `INVALID_TRANSITION`, `NOT_FOUND`,
`VALIDATION_FAILED`.

## Shared shapes

```ts
type ConversationStatus = "idle" | "replying" | "waiting_for_approval" | "closed";

type ContextMeter = {
  usedTokens: number;                 // provider-reported, last reply step (R9)
  windowTokens: number | null;        // null = unknown → show tokens only, no suggestion
  windowSource: "provider" | "runtime_probe" | "assumed_default" | null;
  limitTokens: number | null;         // sends refused and model requests not sent from here: floor(0.90 × window) for
                                      // runtime_probe | assumed_default, = window for provider, null when unknown (R9)
  share: number | null;               // usedTokens / windowTokens, 0..1+
  suggestHandoff: boolean;            // share ≥ 0.60
  costUsd: number;
  costPartial: boolean;
  measuredModelId: string | null;     // model that produced usedTokens; UI notes it when the agent's model changed since (R9)
};

type ConversationSummary = {
  id: string; agent: { id: string; name: string; deleted: boolean };
  title: string; titleSource: "auto" | "owner";
  status: ConversationStatus; archived: boolean;
  createdAt: string; lastActivityAt: string;
  pendingCount: number; meter: ContextMeter;
};

type PendingMessage = { id: string; ordinal: number; text: string; createdAt: string };

type ConversationDetail = ConversationSummary & {
  seedNote: string | null;
  continuesFrom: { id: string; title: string } | null;
  continuedBy: { id: string; title: string } | null;
  activeTurn: { id: string; number: number; kind: "reply" | "handoff"; state: ExecutionState } | null;
  pending: PendingMessage[];                           // oldest first
  canSend: boolean;
  sendBlockedReason: { code: ErrorCode; message: string } | null;
  lastSeq: number;                                      // conversation events, for topic subscription
  handoff: Handoff | null;                              // latest non-final handoff, if any
};

type ConversationTurn = {
  id: string;                        // execution id
  number: number; kind: "reply" | "handoff";
  state: ExecutionState; usedTools: boolean; excludedFromContext: boolean;
  createdAt: string; endedAt: string | null;
  usage: ExecutionUsage;
  lastSeq: number;                   // execution events, for `execution:<id>` subscription
  events: ExecutionEvent[];          // chat-relevant types only (see below), seq order
};

type Handoff = {
  id: string; mode: "agent" | "manual";
  status: "generating" | "ready" | "failed" | "cancelled" | "confirmed";
  draft: string | null; error: { code: string; message: string } | null;
  turnId: string | null; toConversationId: string | null; createdAt: string;
};
```

Chat-relevant execution event types returned in `ConversationTurn.events`: `conversation.message_delivered`,
`execution.state_changed`, `agent.message`, `tool.requested`, `tool.authorized`, `tool.denied`, `tool.held`, `tool.executing`,
`tool.succeeded`, `tool.failed`, `tool.outcome_unknown`, `approval.requested`, `approval.decided`, `visual.captured`,
`resource.in_use`, `resource.unavailable`, `limit.reached`, `execution.result`, `execution.error`, `warning`.

## Conversations

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/agents/:agentId/conversations` | `?archived=false&limit=50&cursor` | `200 { items: ConversationSummary[], nextCursor }`, newest `lastActivityAt` first (FR-003); works for deleted agents |
| POST | `/agents/:agentId/conversations` | `{ text, clientMessageId }` | `201 { conversation: ConversationDetail, message: { id, status: "delivered" }, turn: { id, number } }` — created with its first message, title from it (FR-001, FR-002). Same refusals as a send, before anything is stored |
| GET | `/conversations/:id` | — | `200 ConversationDetail` |
| PATCH | `/conversations/:id` | `{ title?: string(1..120), archived?: boolean }` | `200 ConversationSummary` (rename sets `titleSource: "owner"`) |
| DELETE | `/conversations/:id` | — | `204`; `409 INVALID_TRANSITION` while a turn is active or a handoff is generating (FR-023). The UI asks for confirmation first |
| POST | `/conversations/:id/messages` | `{ text: string(1..20000, trimmed), clientMessageId: uuid }` | `202 { message: { id, ordinal, status: "delivered" \| "pending" }, turn: { id, number } \| null }`; refusals: `AGENT_DELETED`, `AGENT_DISABLED`, `AGENT_MISCONFIGURED`, `PROVIDER_CREDENTIAL_MISSING`, `MODEL_UNAVAILABLE`, `PERMISSION_MISSING`, `PENDING_QUEUE_FULL`, `CONTEXT_WINDOW_EXCEEDED`. Repeating a `clientMessageId` returns the first outcome (R6). With no active turn but pending messages (after `continue_blocked`) the new message joins them and one turn starts with all of them, oldest first. `409 INVALID_TRANSITION` while a handoff is `generating` (R17) |
| POST | `/conversations/:id/stop` | — | `200 { discarded: Array<{ id, text }>, turn: { id, state } \| null }` — discards pending, cancels the active turn (FR-016). Idempotent. Also valid with no active turn (e.g. after `continue_blocked`): discards the pending messages and returns their texts, `turn: null` |
| POST | `/conversations/:id/resume` | — | `202 { turn: { id, number } }` — starts a turn with the pending messages after a `continue_blocked` note; same refusals as a send |
| GET | `/conversations/:id/turns` | `?before=<turnNumber>&limit=10` (max 50) | `200 { turns: ConversationTurn[], nextBefore: number \| null }`, newest turn first |
| GET | `/conversations/:id/events` | `?afterSeq=0&limit=500` | `200 ConversationEvent[]` (REST backfill of the topic) |

### Handoff

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/conversations/:id/handoffs` | `{ mode: "agent" \| "manual" }` | `202 Handoff` (`agent`: a handoff turn starts, same refusals as a send except `CONTEXT_WINDOW_EXCEEDED`; `manual`: `ready` with empty draft); `409 INVALID_TRANSITION` while a reply turn or another generation is active. While it generates, sends to the conversation answer `409 INVALID_TRANSITION` |
| GET | `/conversations/:id/handoffs/:handoffId` | — | `200 Handoff` |
| POST | `/conversations/:id/handoffs/:handoffId/confirm` | `{ note: string(1..20000), title?: string(1..120) }` | `201 { conversation: ConversationDetail }` — new conversation, same agent, `seedNote` = note (redacted), links both ways (FR-027). Only from `ready` |
| POST | `/conversations/:id/handoffs/:handoffId/cancel` | — | `200 Handoff` (cancels the handoff turn if generating) |

## History

| Method | Path | Query | Response |
|---|---|---|---|
| GET | `/history` | `?agentId&from&to&limit=50&cursor` | `200 { items: HistoryItem[], nextCursor }` newest first |
| GET | `/executions` | existing + `kind=task\|all` (default `task`) | unchanged shape; default excludes conversation turns (FR-022, FR-034) |
| GET | `/executions/:id` | — | `ExecutionDetail` + optional `conversation: { id, title, turnNumber, kind } \| null` |
| DELETE | `/executions/:id` | — | unchanged for tasks; `409 PART_OF_CONVERSATION` for turns |

```ts
type HistoryItem =
  | { kind: "execution"; sortAt: string; execution: ExecutionSummary }           // tasks only, unchanged summary
  | { kind: "conversation"; sortAt: string; conversation: {
      id: string; title: string; agent: { id: string; name: string };
      toolTurns: number; lastToolTurnAt: string; costUsd: number; costPartial: boolean;
      replies: Array<{ id: string; number: number; state: ExecutionState; createdAt: string; endedAt: string | null; task: string }>; // tool-using replies only, newest first, max 20 (link to the conversation for more)
    } };
```

A conversation appears only when `toolTurns ≥ 1`; `sortAt = lastToolTurnAt`.

## Approvals (additive)

`ApprovalView` gains `conversation: { id: string; title: string } | null` so the tray links to the chat. Deciding stays
`POST /approvals/:id/decide` (unchanged): the chat's inline card calls the same endpoint (FR-017). No conversation endpoint can
decide, create or change an approval, grant or policy (FR-018).

## Dashboard (contract unchanged)

`GET /dashboard` keeps its shape. `executions.active`, `executions.recent`, `executions.last24h` and
`executions.successRate24h` cover tasks only; spend totals include conversation turns; `recentEvents` includes events of reply
turns only for `tool.*` and `approval.*` types (R11).

## Security notes

- Every route is owner-scoped (404 for another owner's ids) and CSRF-guarded like the rest of `/api`.
- Texts in responses are the redacted stored values; secrets never appear (FR-036, SC-011 canary scan extended to these routes).
- The handoff `draft`/`note` and `seedNote` are model/owner text: rendered as plain text, never HTML.
