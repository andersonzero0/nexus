# Architecture

Decisions and their reasons live in [docs/adr/](adr/). This page is the map.

## Process topology

```
 browser ──REST/WebSocket──▶ control plane (127.0.0.1) ──▶ Postgres 18 / Redis 8 (127.0.0.1, passwords)
 (apps/web)                    │  authorizer · tool gateway · adapters · audit · secrets
                               │
       BullMQ + internal API   │   0600 Unix socket + token          0600 Unix socket + token
   ┌───────────────────────────┤   ┌─────────────────────────┐      ┌──────────────────────┐
   ▼                           │   ▼                         │      ▼                      │
 agent runtime            environment runtime            host bridge (user-enabled only)    │
 (no DB, no Docker,       (only holder of the            folders + restricted terminal      │
  no inbound port)         Docker socket)                                                   │
                               │                                                            │
                               ▼  one bridge network per environment                        │
                       desktop container (+ env-agent): no Docker socket, no host mounts,   │
                       no published ports, no route to NEXUS services                       │
```

| Unit | Role | Reachable by |
|---|---|---|
| `apps/web` | The UI (canvas, monitor, approvals, history) | The user's browser |
| `apps/control-plane` | Owns the data, the master key, authorization, the tool gateway and every adapter | Loopback only; needs a session cookie, a CSRF header and an allowed `Origin`/`Host` |
| `apps/agent-runtime` | Runs the reasoning loop of an execution | Pulls jobs from Redis; talks to the control plane with an execution-scoped token |
| `apps/environment-runtime` | Creates, starts, stops and deletes environment containers | Control plane only, over a `0600` Unix socket with a token |
| `apps/host-bridge` | Performs folder/terminal operations the user enabled | Control plane only, over a `0600` Unix socket with a token |
| `images/desktop-linux`, `images/env-agent` | The environment container and the small agent inside it | The control plane, through the environment runtime's network path |
| `packages/*` | `contracts` (every payload schema), `domain` (state machines, `authorize()`, path confinement), `redaction`, `telemetry`, `testkit` | Imported; layer rules enforced by `pnpm depcruise` |

## Request path of a tool call

1. The agent runtime asks the control plane to run a tool (`POST /executions/:id/tool-calls`) with its execution token.
2. The **gateway** validates the input, then `authorize()` evaluates tool, assignment, grant, restrictions, resource scope
   and approval policy against *current* state. Default is deny; every denial is audited.
3. If an approval is required the call is held; the decision is re-authorized with the then-current state.
4. The matching **adapter** (environment, host, MCP, global) executes it and the result is redacted and recorded as events.

An agent can never change permissions, policies or configuration: no tool exists for it.

## Trust boundaries

| Trusted | Untrusted |
|---|---|
| NEXUS processes (run as your OS user), the control plane's decisions | Model output; anything an agent reads (web pages, files, tool and MCP output); environment containers; other local programs and network peers |

- **Network**: every listener binds `127.0.0.1` or a `0600` Unix socket. Requests are checked for `Host`, `Origin`, a session
  and, for mutations, a CSRF header; WebSocket upgrades are authenticated and origin-checked.
- **Docker**: only `environment-runtime` holds the socket. Containers get no published ports, no host mounts and an isolated network.
- **Host access**: the bridge holds no authority of its own. The control plane pushes the capability set the user enabled
  (empty at start). Paths are confined by fd-relative traversal (no symlink or hardlink escape); terminal commands are
  exact executables plus an argument pattern, run without a shell, with a scrubbed environment and a private `HOME`.
  Programs that run other programs (shells, `env`, `find`, `tar`, interpreters without a pattern, ...) cannot be enabled.
- **MCP**: servers are untrusted. Their tools are unusable until granted per agent; descriptions and results never change
  permissions; redirects are refused; bearer tokens are decrypted only inside the MCP client.
- **Secrets**: encrypted at rest with a master key in `$NEXUS_DATA/secrets`; registered with a redactor for as long as they
  are in memory; scanned for in tests across the database, blobs, logs, REST, WebSocket and OTLP exports (`pnpm test:secrets`).

## Conversations (spec 003)

An agent has many **conversations**; each is a chain of **turns** and each turn is an `executions` row created through the same
`SubmissionCore` as a task, so limits, approvals, the tool gateway, audit and redaction apply unchanged (ADR-0009).

- `modules/conversations` (REST: `/agents/:id/conversations`, `/conversations/:id/{messages,stop,resume,turns,events,handoffs}`) orchestrates the
  executions module; it imports no adapters or permissions, and `executions`/`agents` never import it (they expose hook registries).
- Messages sent while a reply works wait as `pending` and are taken by the runtime at the next step boundary (`/inbox`); what is left when
  the turn ends starts the next turn in the same transaction (the terminal hook, also used by crash recovery).
- The model context of a turn is the seed note + the sealed transcripts of the earlier reply turns; the meter is the provider's own token count
  against the model's window (probed for Ollama). A long conversation continues in a new one from an owner-reviewed **handoff note**.
- History (`GET /history`) shows a conversation as ONE entry however many turns it has; the Executions page and task list are unchanged.

## Prompt, memory and quality (spec 004)

`modules/prompt` (global; `executions` and `gateway` use only `PromptAssemblyService` and `RunPromptRepository`) assembles the system text in
layers at the first claim of a run and freezes it in `run_prompts` with the tools sent, the excerpt budget and the counters (ADR-0010).

- **Assembly flow**: claim → settings + profile + card (grants, resource names, integration lines) → memory selection (BM25-lite, budget) →
  tool offer (pins, groups, aids) → `assemblePrompt` (pure, `packages/domain/src/prompt`) → reductions in a fixed order if over budget →
  `run_prompts`. A turn of a conversation reuses the conversation's **frame** (`conversation_prompt_frames`) so the prefix stays byte-equal.
- **Aids** (`tools.find`, `output.read`, `resources.list`) are platform tools (`platform_aid`): offered per run, executed in the gateway by
  `platform-aids.ts`, never listed by `GET /tools`.
- **Reminder route**: `POST /internal/v1/executions/:id/reminder` (runtime asks, control plane decides under the execution lock, event `platform.reminder`).
- **Prompt-test route**: `/prompt-tests/:id/claim` and `/result` (internal) behind the `prompt-tests` queue; a Test never creates an execution.
- `modules/quality` registers a terminal hook and an agent-deleted hook (like conversations): it folds counters into `agent_quality_daily`,
  stores `owner_labels` and serves `GET /agents/:id/quality`. Aggregates have no FK to executions, so retention keeps them.

## Data and realtime

- Postgres is the source of truth: the append-only event store (`execution_events`) is the authoritative history.
- Large payloads (captures, tool outputs) go to a file blob store under `$NEXUS_DATA/blobs`, with deletion times.
- Redis carries job queues and realtime fan-out. The UI subscribes over one WebSocket to topics
  (`executions`, `execution:<id>`, `conversations`, `conversation:<id>`, `environments`, `resources`, `approvals`, `dashboard`) and resumes by sequence number.
