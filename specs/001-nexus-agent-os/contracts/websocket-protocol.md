# Contract: Real-time WebSocket Protocol (Frontend ↔ Control Plane)

**Endpoint**: `GET /api/ws` (upgrade) · **Auth**: session cookie + `Origin` allowlist checked at upgrade
(close `4401` / `4403`) · **Encoding**: JSON text frames · **Schemas**: `packages/contracts/src/ws/*`
(every frame validated on both ends; invalid client frames → `error` frame, connection kept).

Purpose: live delivery (Principle VII) with durable backfill from Postgres so the socket is never the
only source of history (Principle VI, FR-051).

## Envelope

```ts
// client → server
type ClientFrame =
  | { op: "subscribe"; id: string; topic: Topic; afterSeq?: number }   // afterSeq only for execution topics
  | { op: "unsubscribe"; id: string; topic: Topic }
  | { op: "ping"; id: string };

// server → client
type ServerFrame =
  | { op: "subscribed"; id: string; topic: Topic; snapshot?: unknown }      // snapshot for non-execution topics
  | { op: "event"; topic: Topic; seq?: number; event: NexusEvent }           // seq present for execution topics
  | { op: "backfill_complete"; topic: Topic; lastSeq: number }
  | { op: "error"; id?: string; code: string; message: string }
  | { op: "pong"; id: string };

type Topic =
  | `execution:${string}`     // all events of one execution (Live Monitor, details)
  | "executions"              // summary changes of all executions (lists, dashboard)
  | "approvals"               // pending approval created/decided
  | "environments"            // environment status/utilization/template image progress
  | "resources"               // resource status/grant changes
  | "dashboard";              // metric deltas
```

## Backfill and ordering rules

1. On `subscribe` to `execution:<id>` with `afterSeq = n`, the server reads persisted events with
   `seq > n` in order, sends them as `event` frames, then `backfill_complete { lastSeq }`, then live events.
2. Live events produced during backfill are buffered and de-duplicated by `seq`; the client also
   de-duplicates by `seq` and requests a gap fill via REST `GET /executions/:id/events?afterSeq` if it
   detects a gap.
3. Non-execution topics deliver a fresh `snapshot` on subscribe and deltas afterward (no seq; the client
   refetches the snapshot after reconnect).
4. Client reconnect: exponential backoff 0.5 s → 10 s with jitter; on reconnect it resubscribes with its
   last `seq` per execution topic. The monitor shows "Reconnecting…" while disconnected (edge case).
5. Server sends WS ping every 15 s; a connection silent for 45 s is closed.
6. Target latency: event committed → frame sent < 500 ms p95 (SC-004 budget 2 s end-to-end).

## Execution event types (`NexusEvent` for `execution:*` topics)

Common fields: `{ id, executionId, seq, type, at, actor: "user"|"platform"|"runtime"|"agent",
stepId?, toolInvocationId?, resourceId?, visualCaptureId?, approvalRequestId?, traceId? }`.

| `type` | Payload | Notes |
|---|---|---|
| `execution.state_changed` | `{ from, to, reason?, activity }` | Every transition (FR-014) |
| `execution.activity_changed` | `{ activity }` | `thinking \| requesting_tool \| executing \| waiting_for_approval \| waiting_for_resource \| held_by_user \| finished` (FR-018) |
| `execution.queued_waiting` | `{ resourceId, resourceName, waitLimitS }` | "waiting for resource" (edge case) |
| `step.started` | `{ index }` | activity → thinking |
| `model.call_started` | `{ modelId, provider }` | |
| `model.retry_scheduled` | `{ attempt, delayMs, error: {status?, code, message} }` | Visible retries (edge case) |
| `model.call_completed` | `{ modelId, stopReason, usage, estCostUsd, captureAvailable, thinkingSummary? }` | `thinkingSummary` only when the provider returns one and display is `summarized` |
| `model.refused` | `{ modelId, category?, fallbackModelId? }` | Provider refusal surfaced explicitly |
| `agent.message` | `{ text }` | Interim assistant text (redacted) |
| `tool.requested` | `{ toolKey, resourceId?, capabilityKey?, paramsMasked }` | Agent *requests* (Principle VIII) |
| `tool.authorized` | `{ grantId?, decision: "allowed" }` | Platform authorization |
| `tool.denied` | `{ reason, code }` | FR-038; also audited |
| `tool.held` | `{ reason: "user_control" \| "resource_unavailable" }` | |
| `tool.executing` | `{}` | activity → executing |
| `tool.succeeded` | `{ durationMs, resultSummary, truncated }` | Only after platform confirmation (FR-018) |
| `tool.failed` | `{ durationMs, error }` | |
| `tool.outcome_unknown` | `{ safeToRetry }` | After restart (FR-020) |
| `approval.requested` | `{ approvalRequestId, operation, resourceId, paramsMasked, expiresAt? }` | Also on `approvals` topic |
| `approval.decided` | `{ approvalRequestId, decision: "approved"\|"rejected"\|"expired", note? }` | |
| `resource.acquired` / `resource.released` | `{ resourceId, exclusive }` | Leases |
| `resource.in_use` | `{ resourceId, resourceType }` | Drives "resource currently in use" label (FR-045) |
| `resource.unavailable` | `{ resourceId, reason }` | Env stopped/crashed mid-execution |
| `resource.control_taken` / `resource.control_returned` | `{ resourceId }` | User takeover handover (edge case) |
| `visual.captured` | `{ visualCaptureId, resourceId, toolInvocationId?, width, height }` | Correlation (FR-047) |
| `input.activity` | `{ resourceId, kind: "click"\|"move"\|"drag"\|"scroll"\|"key"\|"type", x?, y?, keys?, textMasked? }` | Mouse/keyboard overlay (FR-045) |
| `grant.revoked` | `{ grantId, resourceId?, toolKey? }` | Shown when revocation affects this execution (US3-AS3) |
| `limit.reached` | `{ limit: "max_steps"\|"max_duration"\|"max_spend", value }` | FR-021 |
| `execution.result` | `{ result }` | Final answer |
| `execution.error` | `{ code, message, stepId?, toolInvocationId? }` | |
| `warning` | `{ code, message }` | e.g., oversized output truncated |

Other topics carry summary DTOs from `contracts/rest-api.md`: `executions` → `ExecutionSummary` deltas;
`approvals` → `ApprovalRequest` created/decided; `environments` → `EnvironmentSummary` + `templateImageProgress`;
`resources` → `ResourceSummary` + grant changes; `dashboard` → metric deltas (FR-060, US7-AS2).

## Close codes

`4401` unauthenticated · `4403` origin rejected · `4408` heartbeat timeout · `4429` too many subscriptions
(> 200 per connection) · `1012` server restarting (client reconnects).
