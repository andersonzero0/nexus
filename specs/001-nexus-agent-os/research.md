# Phase 0 Research: NEXUS Agent Operating System — Core Platform

**Feature**: `001-nexus-agent-os` | **Date**: 2026-11-16 | **Plan**: [plan.md](./plan.md) | **Spec**: [spec.md](./spec.md)

This document resolves every open technical question in the plan's Technical Context. Each entry
records the **Decision**, **Rationale**, and **Alternatives considered**. Versions, licenses, and
maintenance status were checked on 2026-11-16 as the constitution requires ("Licenses and maintenance
status MUST be verified before adopting any external dependency"); exact patch versions are pinned
in lockfiles at implementation time and re-verified then.

No `NEEDS CLARIFICATION` items remain. Four **validation spikes** (§ R21) are scheduled as the first
implementation tasks; they confirm assumptions that can only be proven by running code, and each has
a pre-decided fallback, so none blocks planning.

---

## R1. Process topology and component boundaries

**Decision**: A pnpm monorepo producing these runtime units, all running locally on the user's machine:

| Unit | Constitution layer | Runs as | Privileges / reachability |
|---|---|---|---|
| `apps/web` | Frontend | Static SPA served by the control plane (Vite dev server in development) | Browser only; talks REST + WebSocket to control plane |
| `apps/control-plane` | Control Plane + Resource Adapters + Observability | Host process (NestJS) | Listens on `127.0.0.1` only; owns Postgres schema, blob store, secrets master key; the **only** caller of resource adapters |
| `apps/agent-runtime` | Agent Runtime | Host process (Node worker) | No inbound port, no DB credentials, no Docker access; consumes jobs from Redis, calls control-plane internal API with an execution-scoped token |
| `apps/environment-runtime` | Environment Runtime | Host process (Node) | The **only** process holding the Docker socket; reachable only via a `0600` Unix socket plus a shared token held by the control plane |
| `images/desktop-linux` (+ `env-agent`) | Environment (agent-controlled) | Docker container per environment | Own bridge network; no Docker socket, no host mounts, no route to NEXUS services |
| `apps/host-bridge` (M3) | Host Bridge | Host process, user's account | Only exposes capabilities the user enabled; reachable only via `0600` Unix socket from control plane |
| Postgres, Redis | Infrastructure | Docker Compose (`deploy/compose.yaml`) | Ports published on `127.0.0.1` only, password-protected, on a `nexus-core` network no environment joins |

**Rationale**:
- The constitution mandates a separate Agent Runtime service. Keeping it free of DB credentials and
  adapter access means a compromised or manipulated reasoning loop can only *request* actions; the
  control plane alone *authorizes and executes* them (Principles III, VIII).
- Separating the Environment Runtime confines Docker-socket privilege (which is root-equivalent) to a
  small process with no browser-facing surface (Principle I: "Docker socket MUST NOT be exposed,
  directly or indirectly"). Environments never mount the socket and cannot reach the env-runtime socket.
- Resource adapters live inside the control-plane process as a module behind the `ResourceAdapter`
  contract (see `contracts/resource-adapters.md`). A separate adapter service would add a network hop
  and deployment unit without a security gain, because the adapter caller must be the authorizer anyway.
- Binding the control plane to loopback makes it unreachable from containers (a container's
  `127.0.0.1` is its own) and from the LAN.

**Threat model note** (recorded in ADR-0001): NEXUS's own processes run under the user's OS account
and are trusted code. Untrusted parties are: model output, content the agent reads (web pages, files,
tool/MCP output), environment containers, and other local programs/network peers. Containerizing the
NEXUS services for distribution is a later ADR; it is not needed for the first release.

**Alternatives considered**:
- *Single NestJS process with in-process agent loop and Docker access*: simplest, but puts reasoning,
  authorization, and Docker-socket privilege in one browser-facing process; violates the mandated
  runtime separation and widens blast radius. Rejected.
- *Adapters as a separate service*: no security benefit (see above). Rejected for M1.
- *All services containerized from day one*: complicates host access (M3) and loopback binding;
  deferred.

---

## R2. Agent runtime engine and the durable step loop

**Decision**: The Agent Runtime implements a NEXUS-owned **`StepLoop`** around a `ReasoningEngine`
port. The initial `ReasoningEngine` adapter uses **Mastra** (`@mastra/core` 1.x) in a narrow role:
one model step at a time, with tools declared to the model but **executed by NEXUS** (Mastra client
tools / tools without `execute`), so every tool call returns control to the `StepLoop`, which sends it
to the control-plane **Tool Gateway**. Mastra storage, memory, workflows, and its own suspend/resume
snapshots are **not used** in the first release.

`StepLoop` per iteration:
1. Check control signals (cancel / pause) and limits (steps, duration, spend) — stop with a recorded
   reason if any applies.
2. Ask the control plane to open a step (`step.started`, activity = `thinking`).
3. Call the engine for one model step with the current transcript, abortable via `AbortSignal`.
4. Report usage, stop reason, and (if capture enabled) the redacted request/response.
5. For each tool call: send to the Tool Gateway with an idempotency key; the gateway authorizes,
   applies approval policy, executes through the adapter, and returns a confirmed result — or
   `pending_approval` / `held` / `denied` / `cancelled`.
6. Append the assistant message and tool results to the transcript checkpoint (control plane, append-only).
7. If any call is `pending_approval`, or a pause was requested, end the job with `suspended` — no
   process stays blocked. The control plane enqueues a `continue` job when the approval is decided or
   the user resumes.

**Rationale**:
- Durability lives in **one** place (control-plane Postgres), satisfying Principle VI ("MUST NOT depend
  exclusively on in-memory process state") without duplicating state in Mastra's snapshot store, which
  would also require giving the runtime database access.
- Because the transcript is checkpointed at every step boundary, executions are **durably suspendable**:
  approvals survive restarts (US4-AS4), and pause/resume (FR-017) is supported.
- Tool requests and platform authorization are separate, persisted events (Principle VIII; FR-018: a
  result is never shown as successful before the gateway confirms it).
- Mastra 1.0 shipped on 2026-01-20 and the current line is `@mastra/core` 1.6x. The repository is
  **Apache-2.0** except code under `ee/` directories (Mastra Enterprise License). NEXUS MUST NOT use
  `ee/` features; a lint rule bans imports from `*/ee/*`.
- The `ReasoningEngine` port keeps NEXUS independent of any one framework (Principle IV).

**Gate (Spike S1)**: before building on Mastra, verify that the adapter can (a) return tool calls
without executing them, (b) honor an `AbortSignal` mid-request, (c) report token usage per step, (d)
pass Anthropic-specific request options (adaptive thinking, `output_config.effort`, server-side
`fallbacks`) and surface `stop_reason: "refusal"`, and (e) expose the raw request/response for capture.
**Fallback**: if any item fails, the `ReasoningEngine` adapter calls provider SDKs directly (official
`@anthropic-ai/sdk` for Anthropic; OpenAI-compatible client for local endpoints) behind the same port,
recorded as ADR-0002. Nothing outside `apps/agent-runtime/src/engine/` changes either way.

**Alternatives considered**:
- *Full Mastra agent loop with `requireApproval` / `suspend()` / `resumeStream()`*: works, but makes
  Mastra's snapshot store the source of truth for suspended runs (needs runtime DB access; snapshots are
  deleted when runs finish) and splits execution state across two stores. Rejected.
- *Mastra workflows for durability*: same split-state problem; overkill for a linear agent loop.
- *Temporal / Restate durable execution*: strong guarantees, but new infrastructure not required by
  the milestone (constitution workflow rule). Rejected for now; revisit if multi-host scheduling arrives.

---

## R3. Model providers, cost estimation, retries, refusals

**Decision**:
- **Provider kinds (first release)**: `anthropic` (hosted, user's API key) and `openai_compatible`
  (local or self-hosted endpoint such as Ollama, LM Studio, vLLM, llama.cpp server, using the standard
  `/v1/chat/completions` + `/v1/models` protocol). Adding a provider = adding a `ModelProvider`
  adapter + catalog entry; agent, execution, and permission code are untouched (FR-009).
- **Default model** for new agents with an Anthropic credential: `claude-opus-5-5` (current default
  Claude model; 1M context). The model list per credential comes from the provider's models endpoint
  (`GET /v1/models` on both protocols), which also validates the credential at configuration time
  (FR-010).
- **Anthropic request settings** (per agent, stored in `model_settings`): adaptive thinking (thinking
  cannot be disabled on Opus 5.5; depth is controlled by `output_config.effort`, whose default on Opus 5.5
  is `medium` — NEXUS sets it explicitly per agent); `tool_choice: auto` only (forced `any`/`tool` is
  rejected by current models); streaming for every model call; server-side refusal **fallbacks**
  (`fallbacks: "default"` with beta `server-side-fallback-2026-07-01`) **on by default**, toggleable per
  agent; the model actually used per step is recorded for cost. `stop_reason: "refusal"` becomes a
  distinct `model.refused` timeline event, never a silent failure.
- **Cost estimates**: a bundled, user-editable **model price catalog** (input, output, cache-read
  $/MTok) seeded from published prices (e.g., `claude-opus-5-5`: $4 / $20; `claude-sonnet-5-5`:
  $2 / $10; `claude-haiku-5-5`: $0.10 / $0.50). Local models default to $0. Displayed as "estimated".
  Spend limits (FR-005) use the same estimate.
- **Retries**: provider SDK auto-retries are disabled (`maxRetries: 0`); the `StepLoop` retries 408/429/
  5xx/connection errors with exponential backoff and jitter (honoring `retry-after`), max 4 attempts,
  emitting `model.retry_scheduled` events so retries are visible (spec edge case). After exhaustion the
  execution fails with the provider error stated plainly.
- **External data disclosure (FR-011)**: each credential has `sendsDataExternally`; `anthropic` is
  always `true`; `openai_compatible` is `false` only when the base URL resolves to loopback. The UI
  shows the flag before first use and on agent configuration.
- **Prompt caching**: the system prompt and tool list are kept byte-stable per execution so provider
  prefix caching applies; volatile content goes last.

**Rationale**: Satisfies the spec assumption (one hosted + one local standard-protocol endpoint),
keeps a fully local option, and makes provider behavior visible (FR-010, FR-018, edge cases).

**Alternatives considered**: OpenAI-compatible shim for Claude (loses adaptive thinking, effort,
refusal metadata, exact usage — rejected); provider-native computer-use tools (Anthropic
`computer_toolset_20260801`) — rejected for M1 to keep tools provider-neutral (Principle IV); a
provider-specific mapping can be added later inside the engine adapter.

---

## R4. Execution dispatch, cancellation, exclusive resources, crash recovery

**Decision**:
- **Queue**: Redis 8 + **BullMQ 6.x** queue `executions` with job kinds `start` and `continue`
  (payload: `executionId` only — no secrets in Redis). Runtime worker concurrency defaults to 3.
  `maxStalledCount: 0` so BullMQ never silently re-runs a stalled job; recovery is decided by the
  control plane (below).
- **Authoritative state** is the `executions` row in Postgres; BullMQ is only a dispatch mechanism
  (Principle VI: real-time and queue channels are never the only record).
- **Cancellation (FR-016, SC-008 ≤ 5 s)**: `POST /cancel` sets `cancel_requested_at` and publishes on
  Redis channel `nexus:execution-control`; the runtime aborts the in-flight model call via
  `AbortController`. Independently, the Tool Gateway rejects every tool call for an execution with a
  cancel request — so even a runtime that missed the signal cannot start a new action.
- **Exclusive resources**: `resource_leases` table with a partial unique index (one active lease per
  exclusive resource). Exclusive resources in the execution's resource scope (desktop and browser
  sessions) are leased during `initializing`; if any is held, the execution stays `queued` with reason
  `waiting_for_resource` (naming the resource) until it frees or the user's wait limit expires →
  `failed` with reason. Two agents never drive the same desktop (spec edge case).
- **Liveness**: the runtime renews a per-execution lease (`runner_lease_expires_at`, 15 s TTL, renewed
  every 5 s via the heartbeat endpoint, which also returns pending control signals). A control-plane
  sweeper (every 5 s) marks executions whose runner lease expired as `interrupted`.
- **Restart recovery (FR-020, SC-009)**: on control-plane start, every execution in `initializing` /
  `running` is marked `interrupted`; every tool invocation in `executing` becomes `outcome_unknown`;
  executions in `waiting_for_approval` and `paused` are left untouched (they hold no runner).
  Nothing is re-executed automatically. Each tool carries `safeToRetry`; the gateway's idempotency key
  `(executionId, toolCallId)` returns the stored outcome for duplicate submissions instead of re-running.
- **Limits (FR-021)**: checked by the `StepLoop` before each model call and enforced authoritatively
  by the control plane (continuation refused, duration timer in the sweeper).

**Rationale**: Gives every SC-008/SC-009 guarantee with infrastructure the constitution already names.

**Alternatives considered**: Postgres-only queue (pg-boss / graphile-worker) — fewer moving parts, but
the constitution's direction names Redis/BullMQ and they also carry the control channel; revisit only
if Redis becomes a burden. Redis-held execution state — rejected (durability rule).

**License note**: Redis 8 is tri-licensed (RSALv2 / SSPLv1 / AGPLv3); NEXUS uses the unmodified server
as a separate process under AGPLv3, which imposes no obligation on NEXUS code. BullMQ (MIT) documents
full compliance with Redis ≥ 6.2. Valkey (BSD-3) is a drop-in candidate if licensing needs change (ADR).

---

## R5. Persistence and the event store

**Decision**:
- **PostgreSQL 18** (one database `nexus`, schema `nexus`). **Drizzle ORM 0.45.x** (Apache-2.0) with
  `drizzle-kit` SQL migrations; upgrade to Drizzle 1.0 once it leaves release candidate (1.0.0-rc.5 as
  of this date).
- **Event store**: `execution_events` with `(execution_id, seq)` unique; `seq` assigned by incrementing
  `executions.last_seq` in the **same transaction** that writes the event and any state change. Payloads
  are validated against `packages/contracts` schemas on write and on read.
- **Fan-out**: after commit, the control plane publishes the event on an in-process bus that feeds the
  WebSocket gateway. All events enter through the control plane (the runtime posts them via the internal
  API), so no cross-process pub/sub is needed for the UI. If the process dies between commit and
  broadcast, clients backfill by `seq` on reconnect.
- **Immutability**: `audit_records` is append-only — the application DB role has `INSERT, SELECT` only,
  and a trigger rejects `UPDATE`/`DELETE`. Audit records outlive deleted executions.
- **IDs**: UUIDv7 (time-ordered) for all entities.
- Every record carries `owner_id` (single local user today; multi-user later — spec assumption).

**Alternatives considered**: Prisma 7 (stable, but Prisma 8 RC changes the query API; heavier
generator) — rejected; Kysely (good, but Drizzle's schema-as-code + `drizzle-zod` fit the contracts
package better). SQLite — rejected: constitution names Postgres and concurrent writers need row locks.

---

## R6. Real-time protocol and backfill

**Decision**: One authenticated WebSocket endpoint `GET /api/ws` (library `ws` via NestJS
`WsAdapter`), multiplexing **topics** (`execution:<id>`, `executions`, `approvals`, `dashboard`,
`environments`, `resources`). Clients `subscribe {topic, afterSeq}`; the server first replays persisted
events with `seq > afterSeq` from Postgres, sends `backfill_complete`, then streams live events. Every
message is a zod-validated envelope (`contracts/websocket-protocol.md`). The client reconnects with
exponential backoff and resubscribes with its last `seq` (FR-051). Heartbeat ping every 15 s.

**Rationale**: Principle VII mandates WebSocket delivery; sequence-numbered backfill from the durable
store makes the live channel never the only source (Principle VI). Socket.IO adds rooms/fallbacks NEXUS
does not need and a non-standard protocol.

**Alternatives considered**: Socket.IO (rejected, above); SSE (one-way only; constitution names
WebSocket).

---

## R7. Desktop environment image and live streaming (Selkies)

**Decision**:
- **Base image**: `ghcr.io/linuxserver/baseimage-selkies` pinned to a distro tag and digest (it has no
  `latest` tag; e.g., `debiantrixie`). NEXUS builds `images/desktop-linux` on top: XFCE session,
  Chromium, `xdotool`, screenshot tooling, and the NEXUS `env-agent` (R8).
- **Transport**: Selkies' **WebSocket streaming mode** (the base image default; data socket on 8082
  behind the image's nginx on 3000 at `/websocket`). WebRTC stays disabled (no TURN/UDP needed locally).
- **Access**: the browser never connects to a container directly. The control plane reverse-proxies
  `/api/environments/:id/stream/**` (HTTP + WebSocket upgrade) to the container, authenticating the user
  by session cookie and injecting the per-environment basic-auth password (`CUSTOM_USER`/`PASSWORD`),
  generated at creation and stored encrypted.
- **Roles**: Selkies **secure mode** (`SELKIES_MASTER_TOKEN`) with per-session tokens: the monitor gets
  a **view-only** token by default; a **control** token is issued only when the user takes control of the
  resource (FR-049), which also places a user control hold on the resource (agent operations held).
- **Hardening**: `HARDEN_DESKTOP=true` (disables file transfers, printing, command execution),
  `SELKIES_ENABLE_CLIPBOARD=false`, webcam/microphone/gamepad off, audio off.
- **On-demand streaming (FR-050)**: encoding runs only while a monitor client is connected; no client →
  no stream. Agent-side visual needs are served by action-linked screenshots (R15), not the stream.
- **Quality levels (FR-050)**: user setting `low | balanced | high` maps to Selkies encoder settings
  (framerate, CRF/bitrate, JPEG quality; e.g., low = 15 fps / CRF 35, balanced = 30 fps / CRF 25,
  high = 60 fps / CRF 18) applied through the client settings the protocol accepts or, if not runtime-
  settable, as container start defaults.
- **Fallback (FR-046, SC-005 ≤ 5 s)**: if the stream fails to connect within 3 s or drops, the monitor
  switches to the latest action captures plus 2-second screenshot polling via the env-agent, labelled
  "Live view unavailable — showing screenshots".

**Gate (Spike S2)**: confirm proxying (HTTP + WS) through the control plane, view-only vs control
tokens, on-demand encoding, and the quality mapping. **Fallback**: if secure-mode tokens cannot be
proxied, use two basic-auth credentials (`PASSWORD` for control, `SELKIES_BASIC_AUTH_VIEWONLY_PASSWORD`
for view-only) selected by the proxy.

**Licenses**: Selkies is MPL-2.0; the linuxserver base image scripts are GPL-3.0. NEXUS uses the image
unmodified as a base and publishes its Dockerfile; distributing a built image carries GPL source-offer
obligations for those parts (recorded in ADR-0006).

**Alternatives considered**: noVNC/TigerVNC (higher latency, weaker encoding, SC-005 at risk);
KasmVNC (viable, but the constitution names Selkies); Selkies WebRTC mode (lower latency on LAN, but
needs UDP/TURN and is harder to proxy/authorize).

---

## R8. Computer interaction (desktop control)

**Decision**: A small TypeScript **`env-agent`** service runs inside each desktop container and is the
container's single authenticated ingress for automation (bearer token generated per environment,
stored encrypted, injected at container creation). It exposes a `DesktopControl` API
(`contracts/environment-runtime.md`): screenshot (X11 capture → PNG/WebP), mouse (move, click, double
click, drag, scroll), keyboard (type, key combos), cursor position — implemented with `xdotool` on the
Selkies X display. The desktop resource adapter in the control plane is its only client.

**Rationale**: The `xdotool` + screenshot pattern is the proven, widely used approach for X11 computer
use, has no extra runtime dependency beyond the image, and keeps the contract NEXUS-owned so the
implementation is swappable ("OpenDesk or an equivalent adapter").

**Alternatives considered**: **OpenDesk** (VitalOps; MIT; Python MCP server for computer use on
macOS/Windows/Linux, using AT-SPI2/xdotool on Linux) — evaluated, not adopted for M1: it would add a
Python runtime and an MCP hop inside the image, and its maturity and maintenance could not be verified
(its PyPI page did not load during research). It remains a candidate implementation behind the same
`DesktopControl` contract (e.g., for host desktop access in M3, where cross-platform support matters).

---

## R9. Browser automation

**Decision**: **Playwright** (Apache-2.0) in the control-plane browser adapter connects to the
environment's Chromium over CDP (`chromium.connectOverCDP`). Chromium runs **visibly** on the Selkies
desktop (so the live view shows the agent browsing) with `--remote-debugging-port` bound to
`127.0.0.1` inside the container; the `env-agent` proxies CDP over an authenticated WebSocket on the
environment network. Browser tools: navigate, read page (accessibility snapshot / text, truncated),
screenshot, click, type, select, press key, download. Downloads are disabled unless the `browser.download`
capability is granted.

**Rationale**: Playwright is the constitution's choice; CDP attach lets agent actions and human viewing
share one real browser; the env-agent proxy keeps CDP (which is full browser control) behind the same
authenticated ingress.

**Gate (Spike S3)**: confirm Chromium's sandbox inside the container (user namespaces) with
`connectOverCDP` through the proxy. **Fallback**: run Chromium with `--no-sandbox`, relying on the
container boundary, documented as a residual risk in ADR-0006.

**Alternatives considered**: Playwright launching its own headless browser inside the container
(invisible to the live view — rejected); browser automation through desktop input only (slow, brittle).

---

## R10. Environment isolation (Docker Engine API)

**Decision**: The Environment Runtime uses **dockerode 4.x** (Apache-2.0) against the local Docker
Engine. Per environment:
- A dedicated bridge network `nexus-env-<id>` (environments cannot see each other, Postgres, Redis, or
  NEXUS services). Outbound internet is allowed (browsing); no ports are published to the host. The
  control plane reaches the container by its IP on that network (Linux hosts route to bridge networks).
- Container hardening: no Docker socket, no host bind mounts (named volume for the home directory only),
  `--cap-drop ALL` plus only the capabilities the s6 init in the base image needs, `no-new-privileges`,
  default seccomp/AppArmor, `pids-limit`, `NanoCpus`/`Memory`/`MemorySwap` from the environment's
  parameters, `shm-size` for Chromium, read-only root filesystem where the base image tolerates it.
- **Capacity check** before create/start: requested CPU/memory vs. host totals minus running
  environments; refuse with a clear reason instead of degrading others (spec edge case).
- Docker events (`die`, `oom`) are streamed to the control plane, which marks the environment
  `failed`/`stopped` and its resources `unavailable`, and notifies affected executions.
- Logs and stats come from the Docker API, passed through the redactor before display.

**Isolation test suite** (Spike S4, then permanent in `tests/security`): from inside an environment,
prove that the control plane, env-runtime socket, Postgres, Redis, other environments, and the Docker
socket are all unreachable.

**Alternatives considered**: gVisor/`runsc` runtime (stronger isolation, but GPU-less GUI performance
and compatibility unknown — optional hardening later); a shared `nexus-envs` network with ICC disabled
(works, but per-environment networks make reachability rules simpler to reason about and test).

---

## R11. Permission and approval enforcement

**Decision**:
- **Single enforcement point**: the control-plane **Tool Gateway**. Every tool call goes
  `requested → authorize → (approval?) → execute via adapter → confirmed result`. Adapters are only
  invocable through the gateway (module boundary + lint rule).
- **Authorization** is a pure function in `packages/domain/permissions`:
  `authorize(operation, activeGrants, approvalPolicies, resourceState, executionState) → Decision`
  with `allow | deny(reason) | require_approval(policy) | hold(reason)`. Default deny (FR-035). It reads
  current grants from Postgres on **every** call (no cache), so revocation takes effect on the next
  operation (FR-036, SC-007). Restrictions (e.g., allowed paths/commands, URL rules) are evaluated here.
- **Capabilities** have `access: read | write` and `sensitivity`; tools map to exactly one capability
  (catalog in `contracts/resource-adapters.md`). Global tools need no resource but must be assigned to the
  agent; MCP tools need an explicit tool grant (FR-039, FR-058).
- **No self-modification path (FR-037)**: no tool maps to permission, policy, credential, or agent
  configuration changes; the internal API used by the runtime exposes no such endpoints; tests attempt it.
- **Approval**: policies per resource or resource type and capability, with seeded conservative defaults
  (host write/command and file delete require approval; navigation/reading in managed environments do not).
  An operation requiring approval is persisted as an `approval_request` with masked parameters and is
  executed **by the control plane with exactly the approved parameters** after approval; expiry (if
  configured) resolves as rejection (FR-043).
- **Audit**: grants/revocations, approval decisions, host capability changes, credential changes, and
  every denied operation write `audit_records` (FR-056, SC-006).

**Alternatives considered**: policy engine (OPA/Cedar) — expressive, but the rule set is small and a
typed pure function is easier to test exhaustively; revisit when multi-user/RBAC arrives.

---

## R12. Secrets, local authentication, and redaction

**Decision**:
- **Secrets at rest**: provider keys, MCP auth, env-agent tokens, and stream passwords are encrypted with
  AES-256-GCM (`node:crypto`) under a 256-bit master key generated on first run at
  `$NEXUS_DATA/secrets/master.key` (mode `0600`), with key versioning for rotation. Only the last four
  characters are shown back (FR-007).
- **Runtime access to provider keys**: the runtime receives the decrypted key for one execution in the
  `claim` response over the local internal socket, holds it in memory only, and never logs it.
- **Local auth**: first-run setup creates a local passphrase (argon2id hash). Session cookie:
  `HttpOnly`, `SameSite=Strict`, `Secure` when served over TLS. All mutating requests require a custom
  header (`X-Nexus-CSRF`); `Host` and `Origin` are checked against an allowlist (`127.0.0.1:<port>`,
  `localhost:<port>`) to block DNS rebinding; WebSocket upgrades check the same.
- **Redaction**: `packages/redaction` holds a registry of live secret values (every decrypted secret is
  registered on use) plus patterns (API key formats, `Authorization` headers, URL credentials). It is
  applied to event payloads on ingest, logs (pino serializers), model captures, environment logs, and
  exports. Approval parameters are masked by sensitive-parameter rules from tool schemas.
- **Secret-leak check (SC-011)**: an automated test seeds canary secrets, runs the core scenarios, then
  scans the DB dump, blob store, log files, and API/WS responses for the canaries.

**Alternatives considered**: OS keyring for the master key (better on desktops with a keyring daemon;
added later as an option); plaintext env vars (rejected).

---

## R13. Blob / object storage — ADR: replace MinIO

**Decision**: A `BlobStore` port with a **local filesystem adapter** (`$NEXUS_DATA/blobs/<kind>/<yyyy>/<mm>/<id>`)
as the first-release implementation, used for visual captures, model request/response captures, and
oversized tool outputs. Content-addressed metadata (`sha256`, size, content type) lives in the `blobs`
table with `delete_after` for retention. An S3-compatible adapter (`@aws-sdk/client-s3`) is added when
remote hosts enter scope; candidate servers then: SeaweedFS (Apache-2.0) or Garage (AGPL-3.0).

**Rationale**: The constitution's initial choice, MinIO, failed the maintenance check: the community
edition lost its console in May 2025, stopped publishing binaries/images in October 2025, entered
maintenance mode in December 2025, and the repository was marked no longer maintained and archived in
February 2026. For a single-user local install, a filesystem store needs no extra service, and the port
keeps the S3-compatible direction open. Recorded as **ADR-0003** (constitution: replacements require an ADR).

**Alternatives considered**: community MinIO rebuilds (trust/maintenance unverified); RustFS (young);
running SeaweedFS/Garage now (an extra service with no first-release benefit — violates "infrastructure
not required by the current milestone MUST NOT be built").

---

## R14. Observability — ADR: Langfuse optional

**Decision**: The **NEXUS event store is the authoritative execution history** (Principles VI, VII).
All services use **OpenTelemetry JS** (Apache-2.0) for traces and metrics, with trace/span IDs carried
on execution events and internal calls; OTLP export is **off by default** and configurable. **Langfuse**
is supported as an optional OTLP destination the user runs themselves, not part of the default stack.
Structured JSON logs via **pino** with redaction.

**Rationale**: Self-hosted Langfuse v3 requires web + worker + Postgres + Redis + ClickHouse + S3
storage, with planning guidance around 4 vCPU / 16 GiB — too heavy for a local-first install whose
reference machine must also run 2 desktop environments and 3 executions (SC-012). Model-call capture,
token usage, and cost are already first-class NEXUS data (FR-053, FR-054). Recorded as **ADR-0004**.

**Alternatives considered**: bundling Langfuse in compose (resource cost above); no OTel (loses
cross-service debugging).

---

## R15. Visual capture and correlation

**Decision**: Every visual-affecting operation (browser navigate/click/type/select/press, desktop
mouse/keyboard) produces an **after-action screenshot** taken by the adapter once the operation is
confirmed, stored as a WebP blob and recorded as a `visual_capture` linked to the tool invocation and its
`visual.captured` event. The Live Monitor timeline links each action to its capture and each capture to
its action (FR-047, SC-002). Mouse/keyboard activity (FR-045) is drawn as an overlay on the live view and
on captures from the operation parameters (click coordinates, key names; typed text masked when the
tool marks it sensitive). The active resource is shown from `resource.in_use` events. Continuous video
recording is out of scope for the first release.

**Alternatives considered**: periodic screenshots (weak correlation, storage cost); recording the
Selkies stream (heavy, and the stream is not running when nobody watches).

---

## R16. Host Bridge (Story 8, milestone M3)

**Decision**: `apps/host-bridge`, a host process started only when the user enables at least one host
capability, reachable only through a `0600` Unix socket with a shared token. Nothing is exposed by
default (FR-031). First capabilities:
- **Host folder** (`host_filesystem` resource): read / write / delete within one root. Confinement:
  resolve the target with `realpath` (parent directory for creates), require the result to be the root
  or under `root + path.sep`; reject symlinks whose target escapes; open the final component with
  `O_NOFOLLOW`, then re-verify the opened descriptor via `/proc/self/fd/<n>` to close the TOCTOU window
  (FR-032). Size caps on reads and writes.
- **Restricted terminal** (`host_terminal` resource): `execFile` without a shell, executable allowlist
  (absolute paths) with argument patterns, working directory restricted to enabled roots, scrubbed
  environment, timeout and output cap; requires approval by default (FR-040).
Every call is authorized by the control-plane gateway first; the bridge re-checks scope as defense in
depth.

**Alternatives considered**: running host operations inside the control plane (mixes host privilege into
the API process); a container with host mounts (cannot provide terminal semantics on the real host).

---

## R17. MCP integrations (Story 9, milestone M3)

**Decision**: Control-plane MCP client using the official **`@modelcontextprotocol/sdk`** (MIT), pinned to
the latest stable major at implementation (v2.x is current; the v1.x line is still maintained). First
connection type: **Streamable HTTP** (the SDK's recommended remote transport). Discovered tools are stored
`not granted` (FR-058); each tool is enabled/disabled and granted per agent. Tool results are treated as
untrusted (FR-059): size cap and truncation flag, content-type checks, `structuredContent` validated
against the tool's declared `outputSchema` when present, and invalid output flagged as an error without
crashing the execution. Calls have timeouts; an unreachable server marks the resource `disconnected` and
agents get an immediate failure (US9-AS3). stdio servers are deferred until they can run inside a
sandbox container (running arbitrary host commands contradicts Principle I).

---

## R18. Frontend stack and AI tooling discovery

**Decision**:
- **React 19 + TypeScript + Vite** (constitution), **HeroUI v3** (MIT; stable since March 2026; built on
  React Aria Components and **Tailwind CSS v4**) as the component system, **TanStack Router** (typed
  routes) and **TanStack Query** (server state; WebSocket events update the query cache),
  **react-hook-form** with zod resolvers using `packages/contracts` schemas.
- Feature-oriented folders (`features/agents`, `features/monitor`, …) with shared design tokens
  (`shared/theme`) for color, type, spacing, radii, shadows; `prefers-reduced-motion` respected; keyboard
  operability and contrast verified with axe in E2E (FR-063).
- **Constitution AI-tooling procedure**: before building UI, the implementer installs and verifies the
  official **HeroUI MCP server** (documented by HeroUI; package name to be confirmed from current docs,
  third-party listings show `@heroui/react-mcp`) and checks HeroUI's `llms.txt` / `llms-full.txt`; Amicro,
  Piixpal, and Stick It Up are consulted only for specific empty-state/onboarding/micro-interaction needs,
  and each adoption is recorded with license and purpose. Outcomes go in `docs/frontend-integrations.md`.
- The frontend never makes authorization decisions; it renders server decisions and calls REST/WS only.

**Alternatives considered**: shadcn/ui + Radix (good, but HeroUI is the constitution's primary
candidate); Redux (unneeded with TanStack Query).

---

## R19. Testing strategy

**Decision**:
- **Unit** (Vitest): domain rules — execution/environment/approval state machines, `authorize()` matrix,
  limits, path confinement, redaction, contracts.
- **Integration** (Vitest + **Testcontainers**): control plane with real Postgres and Redis; runtime
  `StepLoop` against the control plane with a **scripted model provider** (`packages/testkit`) that
  replays deterministic tool-call sequences; environment runtime against real Docker with the desktop image.
- **Contract**: every REST response, WS message, and internal call is validated against
  `packages/contracts` in tests; OpenAPI is generated from the same schemas (Zod 4 JSON Schema).
- **Security suite** (`tests/security`, highest priority per Principle X): permission matrix (no grant,
  read-only vs write, revoked mid-run, self-escalation attempts, prompt-injected escalation requests),
  approval bypass attempts, path traversal/symlink escapes, environment network isolation probes,
  secret-leak canary scan, DNS-rebinding/CSRF/Origin checks.
- **E2E** (Playwright + `@axe-core/playwright`): the brief's core acceptance scenario end to end with the
  scripted provider, plus approval, cancel, revoke, restart-recovery, and dashboard flows.
- **Performance checks**: event latency (SC-004), stream fallback timing (SC-005), UI responsiveness
  under 3 executions + 2 environments (SC-012).
- **Usability criteria** (SC-001–SC-003) are validated by moderated test sessions using the quickstart
  scenarios, not automated tests.

---

## R20. Monorepo tooling and boundary enforcement

**Decision**: pnpm workspaces + Turborepo task runner; Node.js **24 LTS** (CI also runs the current LTS
line); TypeScript strict everywhere (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`);
ESLint (typescript-eslint strict-type-checked, `no-explicit-any` as error with inline-justification
escape); **dependency-cruiser** rules enforcing layer boundaries:
- `apps/web` and `apps/agent-runtime` MUST NOT import `packages/domain/permissions` or any adapter code.
- Only the gateway module may import `control-plane/src/modules/adapters`.
- Nothing imports Mastra `ee/` paths.
NestJS **11.x** (MIT) for the control plane (latest 11.1.x patch at implementation); request validation via
a zod pipe using `packages/contracts`.

---

## R21. Validation spikes (first implementation tasks)

| Spike | Proves | Fallback if it fails |
|---|---|---|
| S1 Mastra engine | Client-executed tools, abort, per-step usage, Anthropic options (adaptive thinking, effort, fallbacks), refusal stop reason, raw request/response capture | Direct provider SDK adapters behind `ReasoningEngine` (ADR-0002) |
| S2 Selkies proxy | HTTP + WS proxy through control plane, view-only vs control tokens, on-demand encoding, quality mapping | Basic-auth view-only/control passwords selected by proxy |
| S3 Chromium CDP | Sandboxed Chromium on the Selkies display, `connectOverCDP` through env-agent proxy | `--no-sandbox` with documented residual risk |
| S4 Isolation | Environment cannot reach NEXUS services, other environments, or Docker socket | Add `DOCKER-USER` iptables rules installed by setup (documented) |

---

## Dependency register (verified 2026-11-16)

| Dependency | Version line | License | Maintenance status | Purpose |
|---|---|---|---|---|
| Node.js | 24 LTS | MIT | LTS | Runtime |
| TypeScript | latest stable | Apache-2.0 | Active | Language |
| NestJS | 11.1.x | MIT | Active (11.1.28, Jul 2026) | Control plane |
| Mastra `@mastra/core` | 1.x | Apache-2.0 (excluding `ee/`) | Active (1.0 GA Jan 2026; 1.6x) | Reasoning engine adapter |
| `@anthropic-ai/sdk` | latest | MIT | Active | Anthropic provider (fallback/direct path) |
| BullMQ | 6.x | MIT | Active (6.0 Jul 2026) | Execution dispatch |
| Redis | 8.x | RSALv2/SSPLv1/AGPLv3 (AGPLv3 used) | Active | Queue + control channel |
| PostgreSQL | 18 | PostgreSQL License | Active | Authoritative store |
| Drizzle ORM / drizzle-kit | 0.45.x (1.0 RC pending) | Apache-2.0 | Active | Data access + migrations |
| Zod | 4.x | MIT | Active | Runtime schemas |
| ws | 8.x | MIT | Active | WebSocket server |
| dockerode | 4.x | Apache-2.0 | Active | Docker Engine API |
| Playwright | latest 1.x | Apache-2.0 | Active | Browser automation over CDP |
| Selkies / linuxserver baseimage-selkies | pinned distro tag + digest | MPL-2.0 / GPL-3.0 | Active | Desktop streaming |
| xdotool | distro package | BSD-3-Clause | Stable | Desktop input |
| `@modelcontextprotocol/sdk` | 1.x (pinned 1.32.2; npm `latest`) | MIT | Active (1.32.2, Oct 2026) | MCP client (M3) |
| OpenTelemetry JS | latest | Apache-2.0 | Active | Traces/metrics |
| pino | 9.x+ | MIT | Active | Logging |
| argon2 (node-argon2) | latest | MIT | Active | Passphrase hashing |
| React | 19 | MIT | Active | UI |
| Vite | latest major | MIT | Active | Build/dev server |
| HeroUI | v3.x | Apache-2.0 | Active (stable Mar 2026) | Component system |
| Tailwind CSS | v4 | MIT | Active | Styling (HeroUI dependency) |
| TanStack Router / Query | 1.x / 5.x | MIT | Active | Routing / server state |
| Vitest, Testcontainers, `@axe-core/playwright` | latest | MIT / MIT / MPL-2.0 | Active | Testing |
| **Not adopted**: MinIO | — | AGPL-3.0 | **Archived Feb 2026** | Replaced (ADR-0003) |
| **Not adopted (default stack)**: Langfuse | — | MIT (core) | Active | Optional OTLP target (ADR-0004) |
| **Evaluated**: OpenDesk (VitalOps) | — | MIT | Unverified | Candidate `DesktopControl` impl |

### Re-verification at the M3 close (T260, 2026-11-18)

Every external package declared in a workspace `package.json` (75 distinct names, runtime and dev) was re-checked against the
npm registry with `pnpm view <pkg> license version time.modified`. Outcome:

- **Licenses**: all permissive (MIT, Apache-2.0, ISC, OFL-1.1 for the self-hosted fonts); the one weak copyleft entry is
  `@axe-core/playwright` (MPL-2.0, dev/test only, never shipped). No GPL/AGPL package is a direct dependency of any workspace (transitive licenses were not audited).
- **Corrections to the table above**: `@modelcontextprotocol/sdk` is on the 1.x line (npm `latest` = 1.32.2, modified 2026-10-23;
  the earlier "v2.4.0" note was wrong) and is **pinned** to 1.32.2 in `apps/control-plane`; HeroUI `@heroui/react` and
  `@heroui/styles` 3.2.x are **Apache-2.0**, not MIT; `drizzle-kit` is MIT (`drizzle-orm` is Apache-2.0).
- **Added since 2026-11-16** (all verified): `@modelcontextprotocol/sdk` 1.32.2 (MIT, US9); `@xyflow/react` 12.12.1, `@dagrejs/dagre`
  3.1.3, `lucide-react` 1.74.0, the four `@fontsource*` packages, `piixpal` 0.4.0, `stick-it-up` 0.4.0 (spec 002, recorded in
  `docs/frontend-integrations.md`); OTLP export (T259) adds **no** package: it uses `@opentelemetry/api` and
  `@opentelemetry/sdk-trace-base` (Apache-2.0, already present) and a small NEXUS-owned OTLP/HTTP JSON encoder.
- **Maintenance**: every package was modified within the last 150 days except two that are stable, feature-complete and widely
  used: `ajv-formats` 3.0.1 (Mar 2024) and `reflect-metadata` 0.2.2 (Mar 2024, a NestJS peer); `dockerode` 5.0.1 (Jun 2026) is the next oldest.
  No archived or deprecated package is in use. `@xyflow/react` is deliberately held at 12.12.1 although 13.x is out; revisit it
  as its own change.
- **Mastra `ee/` is unused**: `@mastra/core` (Apache-2.0 outside `ee/`) is imported only by `apps/agent-runtime/src/engine/mastra/`
  and the `no-mastra-ee` dependency-cruiser rule fails CI on any path into `ee/`.

## ADRs to record in `docs/adr/`

- ADR-0001 Process topology, trust boundaries, and threat model (R1)
- ADR-0002 Reasoning engine: Mastra in client-tool mode behind `ReasoningEngine`; NEXUS-owned durable step loop (R2) — updated if Spike S1 triggers the fallback
- ADR-0003 Replace MinIO with `BlobStore` filesystem adapter (R13)
- ADR-0004 Langfuse as optional OTLP destination; NEXUS event store authoritative (R14)
- ADR-0005 Real-time protocol: topic WebSocket with sequence backfill (R6)
- ADR-0006 Desktop image, Selkies WebSocket mode behind control-plane proxy, Chromium sandbox decision, licensing (R7, R9)
- ADR-0007 Permission enforcement at a single Tool Gateway (R11)

## Sources

- Mastra 1.0 changelog — https://mastra.ai/blog/changelog-2026-01-20
- Mastra agent approval / suspend — https://mastra.ai/docs/agents/agent-approval
- Mastra licensing — https://mastra.ai/docs/community/licensing
- Selkies (linuxserver) docs — https://docs.linuxserver.io/selkies/
- Selkies configuration reference — https://docs.linuxserver.io/selkies/user-guide/configuration/
- Selkies streaming protocol — https://docs.linuxserver.io/selkies/developer-guide/protocol/
- baseimage-selkies — https://docs.linuxserver.io/images/docker-baseimage-selkies/
- MinIO CE status — https://glukhov.org/data-infrastructure/object-storage/minio-dead/ ; https://itsfoss.com/news/minio-moves-away-from-open-source/
- HeroUI v3 stable — https://herouiv3.featurebase.app/changelog/heroui-v3-is-officially-stable-and-pro-pre-sale-is ; https://heroui.com/docs/react/releases
- OpenDesk (PyPI) — https://pypi.org/project/opendesk/
- Langfuse self-hosting — https://langfuse.com/self-hosting.md ; https://langfuse.com/self-hosting/deployment/infrastructure/clickhouse.md
- MCP TypeScript SDK releases — https://releases.sh/modelcontextprotocol ; https://ts.sdk.modelcontextprotocol.io/v2/llms.txt
- NestJS release — https://newreleases.io/project/github/nestjs/nest/release/v11.1.28
- BullMQ changelog / Redis compatibility — https://docs.bullmq.io/changelog ; https://docs.bullmq.io/guide/redis-tm-compatibility/
- Drizzle vs Prisma status — https://tech-insider.org/drizzle-vs-prisma-2026/
- Anthropic model IDs and pricing — Claude API reference (models table cached 2026-11-03)
