# Contract: Agent Runtime ↔ Control Plane changes (feature 004)

Base contracts: [001 runtime-gateway.md](../../001-nexus-agent-os/contracts/runtime-gateway.md),
[003 runtime-gateway.md](../../003-agent-conversations/contracts/runtime-gateway.md). **Schemas**:
`packages/contracts/src/internal/claim.ts`, `internal/gateway.ts`, `internal/prompt-test.ts` (new), `internal/job.ts`. All
changes are **additive**: a runtime that ignores the new fields still runs tasks. Three routes are added to
`INTERNAL_ROUTE_ALLOWLIST` and to `tests/security/internal-api-allowlist.test.ts`. Like every internal route, none of them can
read or change grants, policies, approvals, agent configuration, environments or resources.

## 1. Claim (changed)

At the first claim (`jobKind = start`) the control plane assembles the prompt
([prompt-layers.md](./prompt-layers.md) §1) inside the claim transaction and writes `run_prompts`. A `continue` claim
reads `run_prompts` and returns the **same** `system` and the same tools (sent ∪ found ∪ aids), minus tools that are no longer
usable. Assembly failure `PROMPT_TOO_LARGE` fails the execution (`execution.error` with that code and a clear message; no
model call), just like `PROVIDER_CREDENTIAL_MISSING` today.

```ts
type ClaimBundle = {
  execution: { /* unchanged */ };
  agent: {
    id; name;
    instructions: string;      // CHANGED meaning: the assembled system text (layers 1–4); equals the owner's text when no platform layer applies
    memoryItems: string[];     // DEPRECATED: always []
    reminders?: boolean;       // NEW: reminders enabled for this run (frozen); absent = false
  };
  model: { /* unchanged */
    excerptChars?: number;     // NEW: informative (the gateway applies it); lets the runtime size its own guard
  };
  tools: ToolManifestEntry[];  // CHANGED content: the model-facing projection (resource param, shortening when selection is active, aids)
  /* transcript, executionToken, leaseTtlS unchanged */
};
```

Executions without `run_prompts` (in flight at upgrade) are claimed as before.

## 2. Tool calls (changed)

`ToolCallRequest` is unchanged. `ToolCallResponse` gains two optional fields:

```ts
| { status: "succeeded"; invocationId; result; truncated;
    addedTools?: ToolManifestEntry[] }          // NEW: only from tools.find; offered from the next step
| { status: "denied"; invocationId; reason;
    code?: string }                             // NEW: denial code (reminder kind, quality signals)
```

**Gateway algorithm changes** (001 §4, steps numbered as there):

- **Step 4 (tool resolution)**: `TOOL_UNKNOWN` messages name the closest offered tools (prompt-layers §8). Platform aids
  (`platform_aid = true`) skip the assignment check, but they must be in this run's `aids`. New check after assignment: when
  the run has a `run_prompts` row and the key is not in `tool_keys_sent ∪ tools_found ∪ aids` → `denied TOOL_NOT_OFFERED`.
  The denial is audited as `operation.denied`, as today.
- **Step 6 (resource resolution)**: `resource` (name) or `resourceId`. Unknown name → `failed RESOURCE_UNKNOWN`; ambiguous →
  `failed RESOURCE_AMBIGUOUS`, both listing in-scope names of that type (≤ 10). A name outside the scope is treated as
  unknown and is never confirmed.
- **Results**: text longer than `run_prompts.excerpt_chars` → excerpt + marker + `output_ref`, with the full text in a
  `tool_output` blob (prompt-layers §7). Without a `run_prompts` row, the 32 KB rule applies.
- **Executors** of the new global tools (in the control plane, with no adapter and no resource access):
  - `memory.update` / `memory.remove`: `MemoryService`, scoped to `execution.agentId`.
  - `tools.find`: ranks the agent's usable tools minus the offered set, appends to `run_prompts.tools_found` and the
    conversation frame, and returns `addedTools`.
  - `output.read`: resolves `output_ref` within the execution, or within the executions of the same `conversation_id`.
  - `resources.list`: in-scope resources only, in card format.
- **Counters**: the gateway increments `run_prompts.name_rejections` / `permission_denials` in the same transaction as the
  denial or failure record (codes in prompt-layers §9).
- **Memory writes from the agent**: the verbatim check reads the model-visible `tool_result` texts of this execution and, for
  a turn, of the earlier turns of the conversation (untrusted tools only). It runs inside the memory executor, before insert.

## 3. Reminder (new route, FR-048)

`POST /internal/v1/executions/:id/reminder` (execution token + runner id, like `/transcript`)

```ts
type ReminderRequest  = { runnerId: string; expectedVersion: number; stepIndex: number };
type ReminderResponse = { sent: false } | { sent: true; version: number; entry: TranscriptEntry; kind: "failure" | "denial" };
```

Control plane, in one transaction under the execution row lock:

1. The state must be `running`, with no cancel requested; otherwise `{sent: false}`.
2. `run_prompts.reminders_enabled` must be true and `reminder_sent_at` null; otherwise `{sent: false}`.
3. Steps left > 0 (same rule as the heartbeat); otherwise `{sent: false}`.
4. From `tool_invocations` of this execution (by `created_at`): the last terminal call must be `failed` or `denied`, with no
   later `succeeded`. Otherwise `{sent: false}`.
5. `expectedVersion` must equal `transcript_version`; otherwise `409 VERSION_CONFLICT`.
6. Build the text from the kind and the code (prompt-layers §9). Append one `user` entry `{type: "text", text}`, then emit
   `platform.reminder` with `{kind, code, text}`. Set `reminder_sent_at` and `reminder_kind`.

Idempotent: a retry after the commit finds `reminder_sent_at` set and answers `{sent: false}`. Meanwhile the runtime already
holds the entry from the first answer, because it appends the entry only on `sent: true`.

## 4. StepLoop changes (runtime)

- Tools are a mutable list initialised from the bundle. After a `succeeded` response with `addedTools`, those tools are
  appended (deduplicated by key) and offered from the next `engine.step`.
- The runtime remembers the last tool outcome of this run (`succeeded` | `failed` | `denied` + code), including calls
  replayed by `resolveUnansweredToolCalls`.
- On `end_turn`, when `bundle.agent.reminders` is true and the last outcome is `failed` or `denied`, it calls `/reminder`. On
  `sent: true` it pushes the entry, sets `version` and continues the loop: the heartbeat then step-limit checks run as usual,
  and the next model request sees the note. On `sent: false` it finishes `completed` as today. At most one call per run,
  enforced by the control plane anyway.
- `max_tokens` and `refusal` endings never trigger a reminder.
- Window guard and `promptChars` keep using `bundle.agent.instructions` + the current tools + the transcript.

## 5. Prompt tests (new queue and routes, FR-021)

**Queue** `prompt-tests` (BullMQ), job `{testId: uuid, enqueuedAt}`: no secrets, no text. The runtime starts a second
`Worker` on it (concurrency 2, `maxStalledCount: 0`). The control plane sweeps `queued` / `running` tests older than 2 min to
`failed TIMEOUT`, and every test older than 1 h to `expired` (deleted).

`POST /internal/v1/prompt-tests/:id/claim` (service token, `{runnerId}`) →

```ts
type PromptTestBundle = {
  testId: string; testToken: string;                         // per-test token; hash stored; revoked by /result
  model: { providerKind; baseUrl?; apiKey?; modelId; settings };   // decrypted like a claim; audited provider.credential_used {promptTestId}
  system: string; tools: ToolManifestEntry[];                // exactly what a run with this config and request would receive
  transcript: [{ role: "user", content: [{ type: "text", text: sampleMessage }] }];
  timeoutMs: 60000;
};
```

The test must be in state `queued`. Claim moves it to `running`; any other state → `409 NOT_CLAIMABLE`.

`POST /internal/v1/prompt-tests/:id/result` (test token) with
`{outcome: "done", text, toolCalls: [{name, input}], usage: {inputTokens, outputTokens}, durationMs}` or
`{outcome: "failed", error: {code, message}}`.

The control plane validates and redacts the result. It labels each tool call with the **read-only** authorizer: tool
resolution, input validation, resource resolution and `authorize()` against current grants and policies. The verdicts are
`will_run` | `would_ask_approval` | `would_be_denied` + reason. Nothing is inserted except the `prompt_tests` row update. The
runtime calls `engine.step` once and **never** calls the tool gateway for a test (asserted by
`tests/security/prompt-test-no-side-effects.test.ts`).

## 6. Allowlist additions

```text
"POST /executions/:id/reminder",       // appends one platform-owned note to the caller's own transcript
"POST /prompt-tests/:id/claim",        // returns a one-step request bundle; changes no authority
"POST /prompt-tests/:id/result",       // stores the dry-run result of the caller's own test
```

## 7. Events

`platform.reminder` is the only new execution event. It is **not** emittable by the runtime: it is not in
`RuntimeEventSchema`, and only the reminder route emits it. The 003 conversation projection maps it to a note entry.
