# Operations

## Data directory (`NEXUS_DATA`, default `~/.local/share/nexus`)

| Path | Holds | Notes |
|---|---|---|
| `secrets/master.key` | Key that encrypts provider keys, MCP tokens and environment secrets | `0600`. **Lose it and every stored secret is unreadable.** |
| `secrets/runtime-service.token` | Token the agent runtime and environment runtime use toward the control plane | Regenerated if missing |
| `secrets/host-bridge.token` | Bearer token of the host bridge | `0600`; the only file where it may appear |
| `run/` | Unix sockets of the environment runtime and host bridge | `0600`, recreated on start |
| `blobs/<kind>/<yyyy>/<mm>/<id>` | Large payloads: visual captures, tool outputs, model-call captures | Removed by retention |

Postgres (`nexus-pg`) and Redis (`nexus-redis`) data live in Docker volumes created by `deploy/compose.yaml`; both listen on
`127.0.0.1` only and need the passwords from `.env`.

## Backups

A backup is **three things taken together**: the Postgres database, `$NEXUS_DATA` (`secrets/` and `blobs/`), and `.env`.
Without `master.key` the database restores but its secrets cannot be decrypted.

```bash
set -a; . ./.env; set +a
docker compose --env-file .env -f deploy/compose.yaml exec -T postgres pg_dump -U nexus -Fc nexus > nexus-$(date +%F).dump
tar --exclude='run' -czf nexus-data-$(date +%F).tgz -C "${NEXUS_DATA:-$HOME/.local/share/nexus}" .
```

Restore: stop NEXUS, `pg_restore --clean -U nexus -d nexus < nexus-….dump` inside the container, unpack the data archive
into `$NEXUS_DATA`, start NEXUS. Keep backups private: they contain encrypted secrets and the key that opens them.
Redis holds only queues and realtime state and does not need a backup.

## Retention

Settings → Preferences controls three periods (also `PATCH /settings`):

| Setting | Default | Removes |
|---|---|---|
| `retention_execution_days` | unset (keep until you delete) | Whole executions: events, steps, tool calls, blobs |
| `retention_visual_days` | 30 | Screenshots/visual captures |
| `retention_model_capture_days` | 30 | Full model request/response captures (also switchable off) |

Retention runs hourly inside the control plane (first run about a minute after start). Run it now with
`pnpm nexus retention:run`. Deleting an execution in the UI removes its history and blobs immediately; **audit records are kept**.

### Conversations

A conversation is removed whole (messages, turns, tool entries, captures, files; audit records stay) when its last activity is older than
`retention_execution_days`, or when you delete it. A conversation with a reply running or a handoff note being written is skipped and kept.
`pnpm nexus retention:run` runs the conversation pass as well.

## Context windows (Ollama and other local models)

The meter and the "too long" checks need the model's **effective** context window — what the server really uses, not what the model was trained
for. For Ollama NEXUS asks the server you configured (`/api/ps` for a loaded model, `/api/show` for its `num_ctx`) when you verify the provider
or refresh models, and again (at most once a minute) after a reply on an assumed window. If neither says, Ollama's default **4,096** is assumed
and the meter shows "≈". For such windows NEXUS refuses a send and does not send a request once the conversation reaches **90 %** of the window
(the rest is kept for the reply and for estimation error), instead of letting the server drop the oldest part silently. Raise the window in
Ollama (`num_ctx`, or a Modelfile) and re-verify the provider. Other OpenAI-compatible servers have an unknown window: only the server's own
"too long" error stops a send, and the meter shows tokens only.

Opt-in live check against a local Ollama with `qwen2.5:3b` at `127.0.0.1:11434`:
`RUN_OLLAMA_TESTS=1 pnpm --filter @nexus/agent-runtime test:integration -- ollama-live`. It is skipped by default and never needed by CI.

## Prompt, memory and quality (spec 004)

- **Base prompt versions** are platform content in `packages/domain/src/prompt/base-versions.ts`, seeded into `base_prompt_versions` at boot.
  To publish a new default, append a version to the registry (never edit an existing one: boot refuses a changed hash), ship the release, and
  agents on Default follow it from their next run; Custom agents see a "newer default" notice. Tune through a new version and re-measure.
- **Memory**: lesson review is a per-agent switch (Memory tab); a note that repeats a tool result verbatim waits for review. The
  ceiling (default 200, 10–1,000) refuses further agent saves and is audited once per run (`memory.ceiling_reached`). Clear or bulk-delete in the Memory tab.
- **`PROMPT_TOO_LARGE`** (409): the assembled prompt does not fit the model's window after every reduction. Shorten the instructions or custom base, lower the
  memory ceiling, or use a model with a larger window; the error carries the estimate and the limit.
- **Test MCP server**: `NEXUS_TEST_MCP_INSTRUCTIONS="Manages invoices." pnpm testkit:mcp` starts the testkit server with server instructions (used by the card checks).
- **Reference measurement**: `pnpm eval:reference --selftest` (offline, in CI) and `pnpm eval:reference --model qwen2.5:3b --repeat 3` against the local stack and
  Ollama (see `tests/reference/README.md`); reports go to `tests/reference/reports/<date>-<model>.md`.

## Crash recovery

On start (and every few seconds) the control plane sweeps expired runner leases: such executions become `interrupted`, tool
calls that were executing become `outcome unknown` and are **never re-run automatically**. A conversation turn that is interrupted this way is sealed (its open calls get `OUTCOME_UNKNOWN`), and messages the owner had sent meanwhile start the next reply, which is told the outcome is unknown. Pending approvals survive restarts.

## Observability

- **Logs**: structured JSON (pino), redacted. Level via `NEXUS_LOG_LEVEL` (`info` default).
- **Execution history** is authoritative and lives in Postgres; nothing external is required to debug a run.
- **Traces (optional)**: set `NEXUS_OTLP_ENDPOINT` to export OpenTelemetry traces over OTLP/HTTP. Off by default. One span
  is recorded per tool call (`tool.call`, with `nexus.execution_id` and `nexus.tool_key` only, never inputs, outputs or
  prompts), and execution events written inside it carry the same `trace_id` so a trace joins the event history.
  Everything exported passes the redactor and attributes whose name looks like a credential are dropped.

  | Variable | Meaning |
  |---|---|
  | `NEXUS_OTLP_ENDPOINT` | Base URL (`/v1/traces` is appended) or a full traces URL. Must be http(s) without credentials |
  | `NEXUS_OTLP_HEADERS` | `name=value,name2=value2`, for example an `Authorization` header. Never logged |

  **Langfuse** (ADR-0004) is supported as an optional destination that you run or subscribe to yourself:

  ```bash
  # Langfuse Cloud or a self-hosted instance; the public/secret key pair is base64("pk-lf-…:sk-lf-…")
  NEXUS_OTLP_ENDPOINT=https://cloud.langfuse.com/api/public/otel
  NEXUS_OTLP_HEADERS=Authorization=Basic <base64 public:secret>,x-langfuse-ingestion-version=4
  ```

  Exporting sends metadata (tool names, ids, timings) to that destination: point it at a service you trust. Redirects from
  the collector are refused so credentials cannot be forwarded elsewhere.

## Host access and integrations

Host folders/terminals (`/host`) and MCP servers (`/integrations`) are empty on a fresh install. Revoking a host capability
takes effect at once and kills any command it is running. Terminal commands other than print-only ones (`ls`, `cat`, `echo`, ...) are refused in, or pointed at, any folder that some agent can write: use read-only folders for those commands. The bridge socket and token are recreated under `$NEXUS_DATA`.

## Reset

| Goal | Do |
|---|---|
| Start over, keep infrastructure | Stop NEXUS; `docker exec` into Postgres and `DROP SCHEMA nexus CASCADE;`; delete `$NEXUS_DATA/blobs`; `pnpm db:migrate` |
| Full wipe (including the passphrase and all secrets) | `pnpm infra:down`; `docker volume rm nexus-core_nexus-pg nexus-core_nexus-redis`; `rm -rf "$NEXUS_DATA"`; then Setup again |
| Remove environment containers | Delete the environments in the UI (preferred). Leftover containers, networks and volumes carry the label `nexus.managed=true` (`docker ps -a --filter label=nexus.managed=true`) |

There is no passphrase-recovery path by design: the passphrase protects local access; to regain access without it use the full wipe.
