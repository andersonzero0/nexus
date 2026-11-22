# ADR-0009: Agent conversations (spec 003)

- **Status**: Accepted (2026-11-22)
- **Source**: `specs/003-agent-conversations` (research R1–R18, `contracts/`, `data-model.md`); constitution Principles I, III, IV, V, VII, VIII, IX

## Decision
A conversation is a chain of **turns**; a turn is a normal **execution**. Everything a task is subject to — validation, limits, approvals,
the tool gateway, audit, redaction, recovery, retention — applies to a reply unchanged, because replies are created through the same code
(`SubmissionCore`). The conversation adds ordering, delivery of owner messages, the model context, and the handoff.

- **Turn = execution** (R2). `executions` gains `conversation_id`, `turn_number`, `turn_kind` (`reply` | `handoff`) and
  `excluded_from_context`. A conversation's model context is the seed note (if any) + the sealed transcripts of its earlier reply turns,
  read inside the claim transaction. There is no hidden state and nothing is summarised or dropped.
- **Injection at the step boundary** (R3). Owner messages sent while a reply works are stored `pending`; the runtime takes them through
  `POST /executions/:id/inbox` between two model steps — after the previous step's tool results, before the next request — so every
  provider sees `assistant(tool_calls) → tool(results) → user`. A message that misses the last boundary starts the next reply.
- **In-transaction terminal hook** (R4). `LifecycleService` has a registry of hooks that run inside the transaction that puts a turn in a
  terminal state: the transcript is sealed (a call that never got a result gets `OUTCOME_UNKNOWN`, FR-029), the conversation is released,
  history is updated, `turn.ended` is announced and pending messages start the next turn **in the same transaction**. Recovery after a
  crash goes through the same hook, so nothing is lost and no call is run twice.
- **Deferred, all-or-nothing leases** (R7). A turn is created with `lease_mode = 'deferred'`: a plain reply never waits for an exclusive
  resource; a call that needs one acquires every lease it needs at once, or is held.
- **No compaction**. When a conversation is long the owner continues it in a new one from a note (handoff), not from a lossy summary.
- **Effective-window probing** (R10). `model_catalog_entries.context_window_source` is `provider`, `runtime_probe` or `assumed_default`.
  For Ollama the window is what it truncates to: the loaded model's `context_length` (`/api/ps`), else `num_ctx` from `/api/show`, else its
  default of 4,096 — never the trained length. Re-probed at catalog refresh and, debounced to one minute, after a reply on an assumed window.
- **Frozen turn configuration** (R13). A turn runs with the instructions, model settings and tool keys the agent had when the turn was
  created; a later edit applies from the next turn, and the chat says so ("The agent changed: …", aspects only, never values).
- **In-reply window guard** (R9). The meter is the provider's own count (`input + cacheRead + output` of the last step), so it matches the
  provider. Sends are refused from `floor(0.90 × window)` for probed/assumed windows (the provider's own window otherwise). Inside a reply the
  runtime estimates `ceil(chars × tokensPerChar)` before each request — with the ratio observed on its previous step, else the
  conversation's stored calibration, else 1/3 — and does not send a request that reaches the limit: the turn fails
  `CONTEXT_WINDOW_EXCEEDED`. A rejection before any output is `turn.rejected` (the text goes back to the input); a later one keeps the turn
  and sets the meter to the limit, so the next send is refused with the handoff offer.
- **Lock order execution → conversation** (R6). Every path that needs both takes the execution row (`FOR NO KEY UPDATE`) first. A
  Postgres referential-integrity check between `executions` and `conversations` otherwise deadlocks with the terminal hook.
- **Registries instead of module cycles**. `executions` and `agents` expose hook registries (terminal, step completed, agent deleted,
  retention pass); the `conversations` module registers on init. Neither imports `conversations` (dependency-cruiser rules enforce it);
  `conversations` imports no adapters or permissions.
- **Sends are refused while a handoff generates** (R17): a reply started meanwhile would change the context the note describes. The
  handoff turn has an empty tool manifest, the gateway denies any call from it, it never becomes part of either conversation's context, and
  the owner reviews and edits the note before anything is created.

## Consequences
- Conversation history is execution history: the same events, the same audit, the same retention (a conversation is removed whole).
- One extra Postgres lock hop per terminal turn; measured platform overhead of a plain reply is ~0.1 s at p95 (SC-001 budget 1 s).
- A model that repeats an action whose outcome was unknown can ask again; the platform never re-runs it by itself, and the new request goes
  through the gateway and approvals like any other.
- Non-Ollama OpenAI-compatible servers have an unknown window; for them only the server's own "too long" error applies.

## Alternatives rejected
One long-lived execution per conversation (blast radius, no recovery boundary); a separate chat runtime (a second permission path);
automatic summarisation (lossy and invisible); a tokenizer dependency for the meter (wrong for most local models); trusting Ollama's trained
context length (silent truncation); sending `num_ctx` per request (not portable). Details: `specs/003-agent-conversations/research.md`.
