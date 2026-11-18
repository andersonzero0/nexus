# NEXUS

A local-first operating system for AI agents. You create agents, give them tools and resources (a managed Linux desktop
environment, a folder or terminal on this machine, MCP servers), decide exactly what each agent may do, watch the work
live, and keep a complete, redacted history. Everything runs on your machine; nothing is exposed beyond `127.0.0.1`.

- Agents are **untrusted by design**: they can only *request* actions. The control plane authorizes every operation
  (default deny, re-checked on each call), asks you first for sensitive ones, and records an audit trail.
- Secrets (provider keys, tokens) are encrypted at rest and redacted from logs, history, API/WebSocket output and exports.
- No paid service is required: use a local OpenAI-compatible model (for example Ollama) or the built-in scripted provider.

## Prerequisites

| Requirement | Check |
|---|---|
| Linux x86_64 (reference: 8+ cores, 16 GB+ RAM) | `nproc`, `free -g` |
| Docker Engine, your user in the `docker` group | `docker info` |
| Node.js 24 LTS and pnpm (Corepack) | `node -v`, `corepack enable && pnpm -v` |
| About 15 GB free disk (desktop image + data) | `df -h ~` |
| A model: an Anthropic API key, or an OpenAI-compatible endpoint on loopback | — |

## Setup

```bash
pnpm install
cp .env.example .env            # ports, Postgres/Redis passwords, NEXUS_DATA (default ~/.local/share/nexus)
pnpm infra:up                   # Postgres 18 and Redis 8 on 127.0.0.1 (docker compose)
pnpm db:migrate                 # schema, capability/tool catalogs, default approval policies, price list
pnpm images:build desktop-linux # one-time: the managed desktop environment image
pnpm dev                        # control plane, agent runtime, environment runtime, host bridge, web
```

Open <http://127.0.0.1:7700>; the first visit asks you to choose a local passphrase.

Without a real model: `NEXUS_DEV_SCRIPTED_PROVIDER=1 pnpm dev` registers a **Scripted** provider whose answers come from
`packages/testkit/scripts/*.json`.

## Using it

1. **Providers** → add a model provider, press *Verify*.
2. **Agents** → create an agent (instructions, provider, model, tools).
3. **Environments** → create a desktop environment; its desktop and browser appear as resources.
4. **Access** → grant each agent only the capabilities it needs. Nothing is allowed until you say so.
5. Run a task and follow it on the canvas or the live monitor. Sensitive operations wait for your approval.
6. **Host access** (opt-in) shares a folder (read-only or read/write) or a restricted terminal; **Integrations** connects MCP servers.
   Both are off until you enable them, scoped to what you choose, and revocable at once.

## Verifying

| Command | What it proves |
|---|---|
| `pnpm typecheck && pnpm lint && pnpm depcruise` | types, lint, layer boundaries |
| `pnpm test` | unit tests (state machines, authorization matrix, path confinement, redaction, contracts) |
| `pnpm test:integration` | control plane with Postgres/Redis, runtime, environment runtime, host bridge |
| `pnpm test:contracts` | every REST/WebSocket/internal payload matches `packages/contracts` |
| `pnpm test:security` | permission matrix, escalation and injection attempts, approval bypass, path escapes, CSRF/Origin, WebSocket auth |
| `pnpm test:secrets` | canary secrets never appear in the database, blobs, logs, API/WebSocket output or OTLP exports |
| `pnpm test:e2e` | Playwright + axe through the real UI |
| `pnpm test:perf` | event latency, stream fallback, UI responsiveness |

The full validation scenarios are in [specs/001-nexus-agent-os/quickstart.md](specs/001-nexus-agent-os/quickstart.md).

## More

- [docs/architecture.md](docs/architecture.md): process topology and trust boundaries
- [docs/operations.md](docs/operations.md): data directory, backups, retention, reset, observability
- [docs/adr/](docs/adr/): architecture decisions
- [specs/](specs/): feature specifications, plans and task lists
