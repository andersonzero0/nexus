# ADR-0001: Process topology, trust boundaries, and threat model

- **Status**: Accepted (2026-11-16)
- **Source**: research R1; constitution Principles I, III
- **Supersedes**: none

## Context
NEXUS runs autonomous agents whose reasoning output is untrusted. The constitution mandates separate
frontend, control plane, agent runtime, environment runtime, adapters, host bridge, and observability layers,
and forbids exposing the Docker socket to agents or environments.

## Decision
A pnpm monorepo producing local runtime units:

| Unit | Runs as | Privileges / reachability |
|---|---|---|
| `apps/web` | SPA (Vite in dev) | Browser only; REST + WebSocket to the control plane |
| `apps/control-plane` | Host process (NestJS) | Listens on `127.0.0.1` only; owns the Postgres schema, blob store and master key; the only caller of resource adapters |
| `apps/agent-runtime` | Host process (Node worker) | No inbound port, no DB credentials, no Docker access; BullMQ jobs + control-plane internal API with an execution-scoped token |
| `apps/environment-runtime` | Host process (Node) | The only holder of the Docker socket; reachable only via a `0600` Unix socket + token held by the control plane |
| `images/desktop-linux` (+ `env-agent`) | Container per environment | Own bridge network; no Docker socket, no host mounts, no published ports, no route to NEXUS services |
| `apps/host-bridge` (M3) | Host process | Exposes only user-enabled capabilities; `0600` Unix socket |
| Postgres 18, Redis 8 | Docker Compose | Published on `127.0.0.1` only, password protected, `nexus-core` network no environment joins |

Resource adapters are a module inside the control plane behind the `ResourceAdapter` contract; the caller of an
adapter must be the authorizer (ADR-0007). Layer boundaries are enforced in CI by dependency-cruiser (R20).

## Threat model
NEXUS processes run under the user's OS account and are trusted code. **Untrusted**: model output; content the
agent reads (web pages, files, tool/MCP output); environment containers; other local programs and network peers.
Controls: loopback binding + local passphrase + CSRF/Origin/Host checks; default-deny authorization re-evaluated
on every operation; secrets encrypted at rest and redacted everywhere; container isolation invariants; audit log.

## Consequences
- A manipulated reasoning loop can only *request* actions; the control plane authorizes and executes them.
- Docker-socket privilege is confined to a small process with no browser-facing surface.
- Containerizing NEXUS's own services for distribution is deferred to a later ADR.

## Alternatives rejected
Single NestJS process with in-process agent loop and Docker access (merges every privilege into the browser-facing
process); adapters as a separate service (no security gain); all services containerized from day one (complicates
host access and loopback binding).
