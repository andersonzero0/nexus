# Contract: Agent Runtime ↔ Control Plane (Dispatch, Internal API, Tool Gateway)

**Participants**: `apps/agent-runtime` (requests) and `apps/control-plane` (authorizes, executes,
persists). **Schemas**: `packages/contracts/src/internal/*`. This contract is the only path by which an
agent affects anything (Principles III, VIII).

## 1. Dispatch (BullMQ on Redis)

Queue `executions`. Job data carries **no secrets and no task text**:

```ts
type ExecutionJob = { kind: "start" | "continue"; executionId: string; enqueuedAt: string };
```

- Options: `jobId = <executionId>:<kind>:<transcriptVersion>` (dedup), `attempts: 1`, `removeOnComplete`,
  worker `maxStalledCount: 0` (no silent re-run; recovery is control-plane-owned).
- `start` enqueued after submission validation; `continue` enqueued when an approval is decided or a
  paused execution is resumed.

## 2. Control channel (Redis pub/sub)

Channel `nexus:execution-control`, message `{ executionId, signal: "cancel" | "pause" }`. Best-effort fast
path; the authoritative signal is returned by every heartbeat and enforced by the gateway.

## 3. Internal HTTP API

Transport: HTTP over Unix socket `$NEXUS_DATA/run/control-plane-internal.sock` (mode `0600`).
Auth: `Authorization: Bearer <runtimeServiceToken>` for `claim`; all other calls use the
**execution token** returned by `claim` (random, bound to one execution and runner, revoked at terminal
state). Base path `/internal/v1`. **No route in this API can read or modify grants, approval policies,
agent configuration, credentials, environments, or resources** (FR-037) — enforced by a route allowlist
test.

| Method | Path | Request | Response |
|---|---|---|---|
| POST | `/executions/:id/claim` | `{ runnerId, jobKind }` | `200 ClaimBundle` · `409 NOT_CLAIMABLE` — claimable only when (`start`) state is `queued` with leases acquired, or (`continue`) state is `running` with a pending continuation and no live runner lease |
| POST | `/executions/:id/heartbeat` | `{ runnerId }` | `{ leaseExpiresAt, controls: { cancel: bool, pause: bool }, limits: { stepsLeft, secondsLeft, spendLeftUsd? } }` |
| POST | `/executions/:id/steps` | `{ index, modelId }` | `{ stepId }` (emits `step.started`, `model.call_started`) |
| POST | `/executions/:id/steps/:stepId/retry` | `{ attempt, delayMs, error }` | `204` (emits `model.retry_scheduled`) |
| POST | `/executions/:id/steps/:stepId/complete` | `StepCompletion` | `{ estCostUsd, limitReached?: LimitKind }` |
| POST | `/executions/:id/transcript` | `{ expectedVersion, entries: TranscriptEntry[] }` | `{ version }` · `409 VERSION_CONFLICT` |
| POST | `/executions/:id/events` | `{ events: RuntimeEvent[] }` (only `agent.message`, `execution.activity_changed`) | `204` |
| POST | `/executions/:id/tool-calls` | `ToolCallRequest` | `ToolCallResponse` (§ 4) |
| GET | `/executions/:id/tool-calls/:idempotencyKey` | — | `ToolCallResponse` (poll for `held` resolution) |
| POST | `/executions/:id/finish` | `FinishRequest` | `204` |

```ts
type ClaimBundle = {
  execution: { id: string; task: string; limits: Limits; transcriptVersion: number };
  agent: { id: string; name: string; instructions: string; memoryItems: string[] };
  model: {
    providerKind: "anthropic" | "openai_compatible";
    baseUrl?: string;
    apiKey?: string;            // decrypted; memory only; registered with redactor; never logged
    modelId: string;
    settings: ModelSettings;    // effort, maxOutputTokens, thinkingDisplay, refusalFallback
  };
  tools: ToolManifestEntry[];   // ONLY tools assigned AND currently usable; JSON Schema inputs
  transcript: TranscriptEntry[];
  executionToken: string;
  leaseTtlS: number;            // 15
};

type ToolManifestEntry = { key: string; description: string; inputSchema: JsonSchema; kind: "global" | "resource" | "mcp" };

type StepCompletion = {
  stopReason: "end_turn" | "tool_use" | "max_tokens" | "refusal" | "pause_turn" | "error";
  modelIdUsed: string;          // differs from requested when refusal fallback applied
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number };
  refusal?: { category?: string };
  capture?: { request: unknown; response: unknown };  // runtime-redacted; control plane re-redacts; dropped if capture disabled
};

type FinishRequest =
  | { outcome: "completed"; result: string }
  | { outcome: "failed"; error: { code: string; message: string; provider?: string } }
  | { outcome: "suspended"; reason: "approval_pending" | "paused" | "held" }
  | { outcome: "cancelled" };
```

## 4. Tool Gateway (`POST /executions/:id/tool-calls`)

```ts
type ToolCallRequest = {
  idempotencyKey: string;   // `${executionId}:${toolCallId}`
  stepId: string;
  toolCallId: string;
  toolKey: string;
  input: unknown;           // validated against tool inputSchema by the gateway
};

type ToolCallResponse =
  | { status: "succeeded"; invocationId: string; result: ToolResultForModel; truncated: boolean }
  | { status: "failed"; invocationId: string; error: { code: string; message: string } }
  | { status: "denied"; invocationId: string; reason: string }               // model sees a tool_result error
  | { status: "pending_approval"; invocationId: string; approvalRequestId: string }
  | { status: "held"; invocationId: string; reason: "user_control" | "resource_unavailable"; retryAfterMs: number }
  | { status: "cancelled"; invocationId: string };

type ToolResultForModel = { content: Array<{ type: "text"; text: string } | { type: "image"; mediaType: "image/webp" | "image/png"; dataBase64: string }> };
```

**Gateway algorithm** (one DB transaction per state change; events emitted for each):

1. **Idempotency**: if `idempotencyKey` exists → return the stored outcome (never re-execute;
   `outcome_unknown` returns `failed` with code `OUTCOME_UNKNOWN`).
2. **Execution gate**: execution must be `running` with this runner; cancel requested → `cancelled`;
   limits exceeded → `failed LIMIT_REACHED`.
3. **Record** `tool_invocations` row `requested` (params redacted/masked) → `tool.requested`.
4. **Tool resolution**: tool exists, enabled, assigned to agent (or MCP tool grant) → else `denied`.
5. **Input validation** against `inputSchema` → else `failed INVALID_INPUT`.
6. **Resource resolution**: resource-bound tools name a target `resourceId` in input (or the single
   in-scope resource of that type); must be in `resourceScope`.
7. **Authorize**: `domain/permissions.authorize(...)` with **current** grants/policies/resource state:
   - `deny(reason)` → `denied`, `tool.denied`, audit `operation.denied` (FR-038).
   - `hold(reason)` → `held` (user control lease or resource unavailable transiently).
   - `require_approval(policy)` → create `approval_requests` (masked params), execution →
     `waiting_for_approval`, `approval.requested`; return `pending_approval`.
   - `allow` → continue.
8. **Execute** via `ResourceAdapter.execute(authorizedOperation)` with timeout and output cap →
   `tool.executing` → `tool.succeeded | tool.failed`; capture after-action screenshot when
   `producesVisual` (→ `visual.captured`, `input.activity`).
9. **Return** the confirmed result.

**Approval continuation**: on approve, the control plane re-runs step 7 (grants may have changed since
the request), executes the operation **with the stored, approved parameters**, records the result, sets
the execution `running`, and enqueues `continue`. On reject/expire, it stores a tool result
`{ error: "rejected by user" | "approval expired" }` and enqueues `continue`. The runtime's `continue`
claim receives the transcript including those results.

## 5. Runtime `StepLoop` obligations

- Never execute tools itself; never call adapters, the DB, or the environment runtime.
- Check heartbeat controls and limits before each model call; abort in-flight model requests on cancel
  within 1 s of the signal (SC-008 budget 5 s).
- Use `tool_choice: auto`; parallel tool calls are sent to the gateway concurrently and all results are
  returned to the model in one message.
- Disable SDK auto-retry; report each retry via `/retry`.
- On `pending_approval` or pause: append transcript, `finish { suspended }`, release the job.
- Redact before sending captures; never log `apiKey` or tool outputs at info level.
