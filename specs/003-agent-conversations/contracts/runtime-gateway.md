# Contract: Agent Runtime ↔ Control Plane changes (feature 003)

Base contract: [001 runtime-gateway.md](../../001-nexus-agent-os/contracts/runtime-gateway.md). **Schemas**:
`packages/contracts/src/internal/claim.ts`, `internal/gateway.ts`. All changes are **additive**: a runtime that ignores them
still runs tasks exactly as today. The route allowlist test (FR-037 of 001) is updated for the one new route, which, like every
internal route, cannot read or change grants, policies, agent configuration, credentials, environments or resources.

## 1. Dispatch

Unchanged (`start` / `continue` jobs, same job id rule). Turns are ordinary executions.

## 2. Claim bundle

```ts
type ClaimBundle = {
  execution: {
    id; task; limits; transcriptVersion; nextStepIndex; lastStepId?;
    conversation?: { id: string; turnNumber: number; kind: "reply" | "handoff" };   // NEW, absent for tasks
  };
  agent; executionToken; leaseTtlS;                 // unchanged; for turns agent.instructions comes from the frozen turnConfig (R13)
  model: { /* unchanged fields; for turns settings come from turnConfig */
    contextWindow?: number | null;                                          // NEW, turns only (absent for tasks)
    contextWindowSource?: "provider" | "runtime_probe" | "assumed_default" | null;   // NEW, turns only
    tokensPerChar?: number | null;      // NEW, turns only: conversation calibration (last reply step inputTokens / promptChars), R9
  };
  tools: ToolManifestEntry[];                        // for kind "handoff": always []; for turns: current resolution ∩ turnConfig.toolKeys
  transcript: TranscriptEntry[];                     // CHANGED for turns: conversation model context + this turn's own entries
};
```

- For a turn, `transcript` = seed-note entry (if any) + sealed transcripts of earlier `reply` turns (skipping
  `excluded_from_context`) + this turn's entries. `transcriptVersion` remains the version of **this turn's own** entries; the
  runtime appends with it as today.
- The prefix is read inside the claim transaction; earlier turns are terminal and sealed, so it cannot change underneath.
- Every claim of a turn (`start` and `continue`) uses the configuration frozen at turn creation (`agent_snapshot.turnConfig`:
  instructions, model settings, tool keys). The manifest is today's resolution filtered to those keys, so it can only shrink; the
  gateway still authorizes every call against current assignments and grants (R13).

## 3. Heartbeat

```ts
type HeartbeatResponse = {
  leaseExpiresAt; controls: { cancel; pause }; limits: { stepsLeft; secondsLeft; spendLeftUsd? };   // unchanged
  inbox?: { pending: number };    // NEW (default 0): owner messages waiting for this turn; always 0 for tasks and handoff turns
};
```

## 4. New route: deliver pending messages

`POST /internal/v1/executions/:id/inbox` (execution token, runner must match)

```ts
type InboxRequest  = { expectedVersion: number; stepIndex: number };
type InboxResponse = { version: number; entries: TranscriptEntry[] /* one user entry per message, oldest first */; delivered: number };
```

Control-plane algorithm (one transaction):

1. Lock the execution; it must be a `reply` turn, `running`, with this runner and no cancel requested → else `409
   INVALID_TRANSITION` (nothing delivered).
2. `transcript_version` must equal `expectedVersion` → else `409 VERSION_CONFLICT`.
3. Lock the conversation; select `pending` messages ordered by `ordinal`. None → `200 { version, entries: [], delivered: 0 }`.
4. For each: insert a `user` transcript entry `[{ type: "text", text }]` (version + 1), mark the message `delivered`
   (`turn_id`, `delivered_step_index = stepIndex`, `delivered_at`), emit execution event `conversation.message_delivered`.
5. Bump `executions.transcript_version`; emit one conversation event `message.delivered`; update `last_activity_at`.
6. Return the new version and the entries; the runtime appends them to its in-memory transcript.

Lock order: execution, then conversation — the global rule of research R6, shared by the terminal hook, `completeStep` and Stop.

Exactly-once: delivery and transcript append commit together; a retried request with the old `expectedVersion` gets
`VERSION_CONFLICT` and the runtime re-reads nothing (the entries are already durable and arrive in any later claim).

## 5. StepLoop obligations (changed)

Per iteration, in this order:

1. `heartbeat` → cancel / pause / limits (unchanged).
2. **NEW**: if `inbox.pending > 0` and `bundle.execution.conversation?.kind === "reply"` → `POST …/inbox` with the current
   version and the step index about to start; append the returned entries. A `VERSION_CONFLICT` fails the turn with
   `RUNTIME_ERROR` (it means two writers, which the runner lease forbids).
3. **NEW (turns only)**: window guard (R9). When `model.contextWindowSource` is `runtime_probe` or `assumed_default`, estimate
   the next request as `ceil(chars(system + tools + transcript) × r)`, where `r` = the ratio `inputTokens / promptChars`
   observed on the previous step of this claim, else `model.tokensPerChar`, else `1/3`; if it is ≥ `floor(0.90 ×
   model.contextWindow)` (the conversation's limit), do not call the model: `finish` failed with `CONTEXT_WINDOW_EXCEEDED` and
   `details: { estimateTokens }`. Other sources rely on the provider's own rejection (§8).
4. `startStep`, model request, `completeStep`, append assistant entry, tool calls through the gateway (unchanged, except that
   for turns `StepCompletion` carries the additive `promptChars: number` — chars of system + tools + transcript sent — which
   the control plane turns into the conversation's `tokens_per_char`).

The tool results of the previous step are always appended before step 2, so the transcript order is
`assistant(tool_calls) → tool(results) → user(injected)`, which every provider accepts.

## 6. Tool Gateway changes

- **Execution gate** gains: a `handoff` turn → every call `denied` (`HANDOFF_NO_TOOLS`, "tools are not available while writing a
  handoff note"), recorded and audited like any denial (R17).
- **Deferred leases** (R7): for an execution with `lease_mode = "deferred"`, before step 7 (authorize) of a call whose resource
  is exclusive: if the execution holds no lease yet → `tryAcquire(scope)` all-or-nothing in id order. Busy → `held`
  `{ reason: "resource_in_use", retryAfterMs }`, `tool.held` event, the turn suspends (`finish { suspended: "held" }`) and the
  lease scheduler enqueues `continue` when the leases are obtained (FIFO by request time) or fails the turn when the user's wait
  limit passes. Leases are released at the turn's terminal state (unchanged).
- Everything else (default deny, current grants per call, approvals, idempotency, audit, redaction) is unchanged; the
  conversation adds no authority (FR-018).

```ts
type ToolCallResponse = /* unchanged */ | { status: "held"; invocationId; reason: "user_control" | "resource_unavailable" | "resource_in_use"; retryAfterMs };
```

## 7. Finish and the terminal hook

`POST …/finish` is unchanged except an optional `error.details: { estimateTokens: number }` (additive, used by the window
guard). For a turn, the control plane runs the conversation terminal hook inside the same transaction as the
terminal state (seal, meter, pending hand-over; data-model "Turn lifecycle"). For a `handoff` turn, `completed` stores the result as
the handoff draft; any other terminal state marks the handoff `failed`/`cancelled`.

## 8. Engine obligations (R16)

- OpenAI-compatible: map the neutral transcript to OpenAI chat messages (assistant `tool_calls`, `role: "tool"` results with
  `tool_call_id`, text content, adjacent user entries merged, `opaque` dropped). Map context-length 400s to non-retryable
  `CONTEXT_WINDOW_EXCEEDED`.
- All engines: a provider "context too long" error → `EngineError("…", "CONTEXT_WINDOW_EXCEEDED", retryable=false)`; the StepLoop
  fails the turn with that code (no retries).
