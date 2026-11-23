# Quickstart & Validation: Agent Conversations (feature 003)

How to prove the feature works end to end, offline. Setup is the one of feature 001
([quickstart](../001-nexus-agent-os/quickstart.md)); only the deltas are here. Contracts:
[REST](./contracts/rest-api.md) · [WebSocket](./contracts/websocket-protocol.md) · [runtime](./contracts/runtime-gateway.md) ·
[scripted provider](./contracts/scripted-provider.md). Entities: [data-model.md](./data-model.md).

## Prerequisites

```bash
pnpm install
pnpm infra:up                      # Postgres 18 + Redis 8 on 127.0.0.1 (.env ports 55432 / 56379)
pnpm db:migrate                    # applies 0009_003_conversations
pnpm --filter @nexus/contracts --filter @nexus/domain --filter @nexus/testkit build   # workspace packages are consumed from dist
NEXUS_DEV_SCRIPTED_PROVIDER=1 pnpm dev
```

Optional local model: Ollama on `127.0.0.1:11434` with `qwen2.5:3b` (no paid key anywhere).

In the UI: add a **Scripted** provider (models `scripted-1`, `scripted-small`, `scripted-nowindow`), create an agent on it,
give it the global tools (`clock.now`, `calculator.evaluate`) and, for approval checks, connect a machine.

## Automated gates

| Command | What it proves | Expected |
|---|---|---|
| `pnpm typecheck && pnpm lint && pnpm depcruise` | strict types, no new layer violations (conversations module never imports adapters; runtime never imports control plane) | 0 errors |
| `pnpm test` | domain: message/handoff state machines, context meter + refusal + 60 % rule, agent-change diff, seal (synthetic results); contracts; engine transcript mapping (R16); scripted provider placeholders/usage | all pass |
| `cd apps/control-plane && npx vitest run --config vitest.integration.config.ts conversations` | send/turn/inbox/terminal hook/Stop/resume/handoff/history/retention/delete against Postgres + Redis + scripted runtime | all pass |
| `pnpm test:contracts` | new REST/WS/internal schemas; OpenAPI regenerated | all pass |
| `pnpm test:security` | parity: permission matrix, approval bypass, prompt injection, revocation mid-reply **run through a conversation** (SC-005); handoff turn cannot call tools; internal allowlist includes only `/inbox` as new route | 100 % same outcome as tasks |
| `pnpm test:secrets` | canary scan extended to conversation rows, conversation events, handoff drafts/notes, `/conversations*` and `/history` responses, `conversation:*` WS frames (SC-011) | 0 hits |
| `pnpm test:e2e` | new `us90-conversations.spec.ts` + all existing us1–us9 unchanged (SC-009) | all pass, 0 serious axe violations |
| `pnpm test:e2e:redesign` | canvas/agent card specs still green with the chat in the agent card | all pass |
| `pnpm test:perf` | new SC-001 check: platform overhead of a plain reply (scripted, no delay) p95 ≤ 1 s | pass |
| `RUN_OLLAMA_TESTS=1 pnpm --filter @nexus/agent-runtime test` | opt-in live check: two-step tool use + a follow-up turn on `qwen2.5:3b` (R16) | pass, no `invalid message format` |

## Validation scenarios

Each maps to a story / success criterion. "Script" = first message starts with `script:<name>`.

### V-C1 Talk and act (US1, SC-001, SC-007 part)

1. Open the agent card → **New conversation**, send `script:chat-basic hello`. **Expect**: agent reply in the chat, no tool
   entry; `GET /executions` and the history list unchanged.
2. Send a follow-up. **Expect**: reply contains the previous message text (`{{lastUser}}`), step passed `requireInTranscript`.
3. In a new conversation send `script:chat-tool what time is it?`. **Expect**: collapsed tool entry `clock.now` → succeeded,
   expandable with the same detail as the execution timeline; history shows one conversation entry with 1 reply.
4. Close and reopen the conversation. **Expect**: same entries, same order.
5. Remove the agent's provider credential and send. **Expect**: refused before anything starts with the task wording; text kept.

### V-C2 Keep talking, then Stop (US2, SC-002, SC-003)

1. Send `script:chat-multistep go`; during the first step send "also check store D". **Expect**: pending chip; work continues;
   at the next step the chip turns into a delivered message placed between the tool entries; the next reply echoes it.
2. Send a message while the last step runs so the reply ends first. **Expect**: it starts the next reply automatically.
3. With two messages pending, press **Stop**. **Expect**: reply cancelled ≤ 5 s, no tool call starts after Stop, both texts back
   in the input (joined by a blank line).
4. Open the conversation in two tabs and send from both while it works. **Expect**: one reply at a time; both delivered in send order.
5. Disable the agent while a reply runs with one pending message. **Expect**: the reply ends and a "could not continue" note
   with **Resume** appears; the message stays pending. Enable the agent and send a new message instead of pressing Resume.
   **Expect**: one reply starts with the pending message first, then the new one.

### V-C3 Same rules (US3, SC-004, SC-005)

1. With an approval policy on a capability, send `script:chat-approval …`. **Expect**: inline approval card (agent, resource,
   operation, masked params) and the same request in the tray; approve in the tray → card resolves in the chat, and vice versa.
2. Send a message while the approval waits. **Expect**: pending; it does not decide the approval; delivered after resume.
3. Ask (scripted) for a tool without a grant. **Expect**: denied with reason in the chat and an `operation.denied` audit record.
4. Revoke a grant mid-reply. **Expect**: the next call needing it is denied.
5. Compare audit trail and chat: every audited action has a chat entry (SC-004 integration test asserts it).

### V-C4 Many conversations, clean history (US4, SC-007)

1. Create three conversations; check order by last activity; rename one; archive one (hidden unless "Show archived").
2. Do 20 plain messages and 2 tool requests in one conversation. **Expect**: history gains exactly one conversation entry with 2 replies.
3. Edit the agent's instructions between two replies. **Expect**: one-line note "The agent changed: instructions" before the next reply.
4. Delete a conversation (confirm). **Expect**: gone from every list; its turns, captures and blobs removed; audit records remain.
5. Delete the agent. **Expect**: its conversations readable, input disabled with "This agent was deleted".
6. Edit the agent's instructions while a reply waits for an approval, then approve. **Expect**: the reply finishes with its
   starting instructions; the next reply shows the "agent changed" note and uses the new ones.

### V-C5 Long conversations (US5, SC-008)

1. Agent on `scripted-small` (2,000 tokens), `script:chat-long`. **Expect**: meter shows % and cost; at ≥ 60 % a suggestion
   "Continue in a new conversation"; replies still run; meter within 5 pp of the scripted reported usage at every step.
2. Accept → handoff note generated (handoff turn, no tools) → edit it → confirm. **Expect**: new conversation seeded with the
   edited note, linked both ways; the old one unchanged.
3. Grow another past the window. **Expect**: send refused with `CONTEXT_WINDOW_EXCEEDED` and the handoff offer; text kept.
4. Agent on `scripted-nowindow`, `script:chat-too-long`. **Expect**: tokens-only meter, no suggestion; the provider error becomes
   the same refusal, the text returns to the input, the conversation context does not include the rejected message.
5. While a handoff note is generating, send a message. **Expect**: refused with "The agent is writing a handoff note. Wait for
   it or cancel it."; text kept.
6. `scripted-small`, the `chat-long` turn whose second step would exceed the window. **Expect**: the reply stops with the window
   explanation and the handoff offer; the meter shows the conversation full; nothing is truncated.
7. Optional, live Ollama: grow a conversation on `qwen2.5:3b` past 90 % of the probed window. **Expect**: the request is not
   sent (window explanation) instead of being truncated by Ollama.

### V-C6 Interruptions (US6, SC-006)

1. Start `script:chat-multistep`, send one pending message, kill the agent runtime and control plane during a tool call, restart.
   **Expect**: the turn shows "interrupted", the running call "outcome unknown" and is not re-run; no half entry; the pending
   message starts the next reply, which sees `OUTCOME_UNKNOWN` for that call.
2. Hit a step limit in a reply, then send. **Expect**: new reply with fresh limits and the full conversation.

### V-C7 Accessibility (FR-033, SC-010)

Keyboard-only: create, send (Enter), newline (Shift+Enter), expand a tool entry, approve inline, Stop, rename, delete. axe in
light and dark: 0 serious violations; reduced motion respected; loading, empty, error and success states visible.

## Validation log

### 2026-11-22 — full gate run (T131)

Host: shared dev machine, load average 7–12 and ~11 of 15 GB RAM in use by another project's restart-looping container during the runs
(see the integration note below). Postgres 18 / Redis 8 from `pnpm infra:up`; scripted provider only; no Ollama installed.

| Gate | Command | Result |
|---|---|---|
| types / lint / layers | `pnpm typecheck && pnpm lint && pnpm depcruise` | 0 errors; no dependency violations (734 modules) |
| unit | `pnpm test` | all pass (web 442 tests, 50 files; domain, contracts, runtime, control-plane unit) |
| contracts | `pnpm test:contracts` | pass |
| integration (not control-plane) | `pnpm test:integration` | host-bridge 15, environment-runtime 23, agent-runtime 20 (+1 opt-in Ollama skipped) — all pass |
| integration (control-plane) | `pnpm --filter @nexus/control-plane test:integration` | **388 tests: 384–388 pass per run; every conversations file passes.** Each full run also showed 1–4 failures in OTHER files that rotated between runs (`retention:run` CLI, `recovery`, `approvals`, `adapters-visual`, `conversations-agent-lifecycle`) with `ECONNRESET` / 15 s hook timeouts, and each of those files passes when run alone (`adapters-visual` 20/20 twice, `retention` 11/11, `recovery` 5/5, `conversations-approvals` 5/5). They are load-related. One of them was a real race and is fixed (below). |
| security | `pnpm test:security` | 12 files, 343 tests pass (conversation parity SC-005, handoff has no tools, approval bypass, permission matrix, isolation) |
| secrets | `pnpm test:secrets` | pass; canary scan now also covers conversation messages, events, handoff drafts and notes, `/conversations*` and `/history` responses, `conversations` / `conversation:*` / `execution:*` WS frames |
| perf | `pnpm test:perf` | pass. **SC-001 send→reply p95 86–104 ms** (median 55–75 ms, 55 sends; budget 1 s); SC-004 3.4 ms; SC-005 live view 256 ms |
| e2e | `pnpm test:e2e` (fresh DB) | **27 passed** — us1–us9 unchanged plus `us90-conversations` US1…US6 and V-C7 accessibility (keyboard-only, axe light + dark, reduced motion) |
| e2e redesign | `pnpm test:e2e:redesign` | 70 passed + 4 flaky that pass on retry (`connections` setup, `keyboard`, `machine-connections`, `sync`); the failing first attempts show `ECONNRESET` / "Not enough capacity: needs 1 CPU / 2048 MB, available 1964 MB" — host memory pressure, not the feature. `machine-panel` (changed assertion, T126) passes. |
| opt-in live Ollama | `RUN_OLLAMA_TESTS=1 …ollama-live` | pass (run later the same day against a local Ollama, `qwen2.5:3b`) |

Found and fixed while running the gates:
- **Race: deleting an agent with a waiting message.** Deletion cancels the agent's turns first; that turn's terminal hook handed the waiting message to a NEW reply
  (the agent was not soft-deleted yet). `AgentsService.isDeleting()` now makes the hand-over stand down; the deletion then discards the message (`messages.discarded`,
  `agent_deleted`) as specified. The test also waits for the first step instead of sleeping 100 ms.
- `a11y-all-views` expected the Executions page to call `/api/executions`; since US4 it calls `/api/history` (tasks and conversations in one list) — the spec's
  loading/error-state probes now target `/api/history`.
- The conversation log is a scrollable region: it is now keyboard-focusable (`tabIndex=0`, axe `scrollable-region-focusable`).
- `conversations-claim` expected no calibration; replies now report `promptChars`, so `tokensPerChar` is set after the first reply.

Resolved after this log: the CLI `nexus retention:run` now runs the conversation pass too (`conversation-removal.ts`, shared with the control plane; covered by `conversations-retention`). Live Ollama check done by hand against Ollama 0.40.15 with `qwen2.5:3b`: `ollama-live` passes and the probe reports `runtime_probe` 4,096 for the loaded model and `assumed_default` for the others.
