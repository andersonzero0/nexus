# Contract: Scripted provider extensions (feature 003, FR-035)

**Code**: `packages/testkit/src/scripted-provider.ts` (schema + `ScriptedProvider`), `apps/agent-runtime/src/engine/scripted/
scripted-engine.ts`, `apps/agent-runtime/src/engine/factory.ts`, `apps/control-plane/src/modules/providers/verifiers/
scripted.verifier.ts`. Dev/test only (enabled by `NEXUS_DEV_SCRIPTED_PROVIDER=1`), as today. All additions are optional; existing
scripts behave exactly as before.

## Script selection

The script is chosen from the **first `user` text block of the claim transcript that starts with `script:<name>`**
(previously: `execution.task`); none → the configured default script, as today. For a task that block is the task, so tasks are
unchanged. For a conversation it is the first owner message that names a script (a seeded conversation's handoff-note entry does
not start with `script:` and is skipped), so one script drives every turn. The engine still skips as many script turns as there
are `assistant` entries in the transcript, so each reply continues where the previous one stopped.

## Schema additions

```ts
type ScriptTurn = {
  text?: string;                         // may contain {{lastUser}} and {{userCount}} (NEW)
  toolCalls?: ScriptToolCall[];
  stopReason?: "end_turn" | "tool_use" | "max_tokens" | "refusal";
  usage?: { inputTokens: number; outputTokens: number } | "transcript";   // NEW "transcript": input = ceil(chars(sent transcript + system)/4), output = ceil(chars(text)/4)
  error?: { status?: number; code: string; message: string; retryable?: boolean };   // NEW retryable (default true, as today)
  delayMs?: number;
  requireInTranscript?: string[];        // NEW: if any string is missing from the sent transcript text, the step fails
                                         //      non-retryably with code SCRIPT_CONTEXT_MISSING (proves context delivery)
};

type Script = {
  name: string;
  turns: ScriptTurn[];
  handoff?: string;                      // NEW: text returned for a `handoff` turn (does not consume a script turn)
};
```

Placeholders: `{{lastUser}}` = text of the last `user` text block in the sent transcript; `{{userCount}}` = number of `user` text
blocks. Both are substituted after redaction-safe trimming to 200 chars.

## Models and windows (verifier)

| Model id | Context window | Use |
|---|---|---|
| `scripted-1` | 32,768 | default, unchanged |
| `scripted-small` | 2,000 | meter, 60 % suggestion, refusal tests |
| `scripted-nowindow` | unknown (`null`) | tokens-only meter, provider "too long" path |

When the claim bundle carries a window (`model.contextWindow`, turns only), the scripted engine emulates a provider that rejects
too-long prompts: if `ceil(chars(sent transcript + system) / 4) ≥ window`, the step fails with non-retryable
`CONTEXT_WINDOW_EXCEEDED` (in-reply overflow tests, research R9). Tasks never carry a window, so they are unchanged.

## Scripts added to `packages/testkit/scripts/`

| Script | Covers |
|---|---|
| `chat-basic` | reply without tools; follow-up using `{{lastUser}}` + `requireInTranscript` (US1-AS1/2) |
| `chat-tool` | reply that calls `clock.now` / `calculator.evaluate` then answers (US1-AS3, SC-007) |
| `chat-multistep` | 3 tool steps with `delayMs` so a message can be sent mid-turn; the next turn text echoes `{{lastUser}}` (US2) |
| `chat-approval` | a call that the test policy requires approval for (US3, SC-005 parity runs) |
| `chat-long` | `usage: "transcript"` replies to grow toward the window (US5, SC-008); its last turn has two steps whose first long text pushes the second request past the window (in-reply overflow) |
| `chat-too-long` | non-retryable `CONTEXT_WINDOW_EXCEEDED` error on the first step (edge case: unknown window) |

Security parity (SC-005) reuses the existing probe scripts (`permissions-probe`, `approval-click`, `host-*`) through a conversation:
the test helper prefixes the first message with `script:<name>`.
