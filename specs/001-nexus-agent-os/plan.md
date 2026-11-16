# Implementation Plan: NEXUS Agent Operating System — Core Platform

**Branch**: `001-nexus-agent-os` (spec directory; work currently on `master`) | **Date**: 2026-11-16 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/001-nexus-agent-os/spec.md`

## Summary

NEXUS is a local-first control plane for autonomous AI agents. A user creates agents (identity,
instructions, model, memory, limits, tools), provisions isolated Linux desktop environments whose
desktop and browser are registered as resources, grants agents per-capability access, submits tasks,
and watches executions live — a structured event timeline linked to a live desktop view — with
cancellation, approvals, history, and audit.

**Technical approach** (details in [research.md](./research.md)):
- **TypeScript monorepo** (pnpm + Turborepo, Node 24 LTS): React 19 + Vite + HeroUI v3 SPA; NestJS 11
  control plane; a separate agent runtime; a separate environment runtime that alone holds the Docker
  socket; an in-container `env-agent`; and (milestone 3) a host bridge.
- **Durable, platform-enforced execution**: the agent runtime runs a NEXUS-owned `StepLoop` around a
  Mastra-based `ReasoningEngine` that only *requests* tool calls; a single control-plane **Tool Gateway**
  authorizes every call against current grants (default deny), applies approval policy, executes via
  resource adapters, and records confirmed results. Execution state, events, and the transcript
  checkpoint live in PostgreSQL 18; BullMQ on Redis 8 only dispatches work. This yields restart-safe
  approvals, pause/resume, sub-5-second cancellation, and honest `interrupted` / `outcome unknown` states.
- **Observability**: sequence-numbered execution events in Postgres, persisted audit records for every
  authorized resource operation and provider-credential use/decryption, streamed over one topic-multiplexed
  WebSocket with backfill; desktop streaming via Selkies (WebSocket mode) proxied and authorized by the
  control plane; every visual action produces a linked after-action screenshot.
- **Providers**: an extensible `ModelProvider` registry with Anthropic (default model `claude-opus-5-5`)
  and OpenAI-compatible local adapters initially; a fake third adapter proves extension without changes to
  agent, execution, or permission behavior. Per-step usage and estimated cost remain provider-neutral.
- **Delivery in three milestones**: **M1** Stories 1–3 (core vertical slice), **M2** Stories 4–7 (first
  release), **M3** Stories 8–9 (host access, MCP), preceded by four validation spikes (research R21).

## Technical Context

**Language/Version**: TypeScript (latest stable, `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`) on Node.js 24 LTS; browser target ES2022.

**Primary Dependencies**: NestJS 11.1.x, `ws` (control plane); Mastra `@mastra/core` 1.x (reasoning engine adapter, non-`ee/` only) with `@anthropic-ai/sdk` as the direct-path fallback; BullMQ 6.x; Drizzle ORM 0.45.x + drizzle-kit; Zod 4 (all contracts); dockerode 4.x (environment runtime); Playwright (CDP attach); Selkies via `ghcr.io/linuxserver/baseimage-selkies` (pinned digest) + xdotool (desktop image); `@modelcontextprotocol/sdk` (M3); OpenTelemetry JS; pino; argon2. Frontend: React 19, Vite, HeroUI v3 + Tailwind CSS v4, TanStack Router + Query, react-hook-form.

**Storage**: PostgreSQL 18 (authoritative: configuration, execution state, events, transcripts, audit); Redis 8 (job dispatch + control signals only); local filesystem `BlobStore` under `$NEXUS_DATA/blobs` (screenshots, model captures, large tool output) — MinIO replaced per ADR-0003.

**Testing**: Vitest (unit, integration, contract), Testcontainers (Postgres, Redis, Docker), Playwright + `@axe-core/playwright` (E2E, accessibility), dedicated `tests/security` suite, scripted model provider for determinism, fake third-provider contract test, fixed-profile perf checks for SC-004/005/012, and a 10-user usability protocol for SC-001/002/003.

**Target Platform**: Linux x86_64 workstation with Docker Engine; UI in a current Chromium/Firefox on the same machine; all services bound to loopback.

**Project Type**: Local-first web application — SPA + backend services + container image, in one monorepo.

**Performance Goals**: event → UI ≤ 2 s p95 (SC-004; internal budget < 500 ms); under the SC-005 fixed profile (reference Linux machine, loopback, 1280×720, `balanced`, one visual session, no proxy), live view lag ≤ 1 s and screenshot fallback ≤ 5 s; cancel → no new action ≤ 5 s (SC-008); approval visible ≤ 2 s (SC-010); management UI ≤ 1 s with 3 executions + 2 environments (SC-012). Provider retries are capped at 3 after the initial request, with 1 s → 2 s → 4 s exponential backoff (5 s maximum).

**Constraints**: loopback-only exposure with local passphrase; default-deny authorization re-evaluated on every operation; no agent-reachable path to change permissions; Docker socket confined to the environment runtime; secrets encrypted at rest and redacted everywhere; no silent failures; no Docker socket, host mounts, or published ports for environments.

**Scale/Scope**: single local user; ≤ 3 concurrent executions and ≤ 2 desktop environments on the reference machine (8+ cores, 16 GB+); 9 user stories, 63 FRs, 14 SCs; ~20 UI views; 6 NEXUS runtime units (web, control plane, agent runtime, environment runtime, env-agent, host bridge) plus Postgres and Redis.

All former unknowns are resolved in [research.md](./research.md); four validation spikes with pre-decided fallbacks (R21) open implementation.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

### Pre-research gate (initial evaluation) — PASS

| Principle / rule | Gate | Status |
|---|---|---|
| I. Security First (NON-NEGOTIABLE) | Least privilege; no unrestricted host access; explicit authorization only; isolated environments; Docker socket never exposed to agents/environments; approvals; untrusted inputs validated; audit | PASS — single Tool Gateway (default deny), socket confined to environment runtime, per-env networks, host bridge opt-in only, immutable audit table covering grants, denials, authorized resource operations, and credential use/decryption |
| II. Agent Independence | Agent owns identity/config/memory/tools/permissions; multi-resource executions; resources shareable; separate lifecycles | PASS — no agent→environment FK; resource scope per execution |
| III. Separation of Responsibilities | Frontend / Control Plane / Agent Runtime / Environment Runtime / Adapters / Host Bridge / Observability; enforcement never in runtime reasoning | PASS — one unit per layer; adapters callable only from gateway |
| IV. Modular & Extensible | Contracts and adapters; no provider/framework coupling | PASS — `ReasoningEngine`, `ModelProvider`, `ResourceAdapter`, `BlobStore`, `DesktopControl` ports |
| V. Type Safety | TS strict; no unjustified `any`; runtime schemas at every boundary | PASS — `packages/contracts` (Zod 4) for REST, WS, internal RPC, adapter I/O, persisted JSON |
| VI. Reliability & Durable Execution | Persisted state; required lifecycle states; cancel/pause/resume/retry; explicit failure handling; idempotency; WS not sole history | PASS — Postgres-authoritative state machine, checkpointed transcript, idempotency keys, leases, sweeper |
| VII. Observability | Structured events; WebSocket delivery; visual monitoring correlated to events; history after disconnects | PASS |
| VIII. Human Control (NON-NEGOTIABLE) | Scoped permissions; configurable approvals; immediate revocation; request ≠ authorization; platform-enforced | PASS — `tool.requested` vs `tool.authorized` events; grants read per call |
| IX. Frontend | React + TS + Vite; feature folders; no backend logic or authority in UI; REST + WS only | PASS |
| X. Testing | Unit, integration, E2E; permissions/isolation/lifecycle prioritized; negative cases | PASS — security suite is a first-class test target |
| Workflow | Vertical slice first; no unneeded infrastructure; runnable throughout; ADRs; license/maintenance checks; complexity justified | PASS with justifications in Complexity Tracking |
| Frontend design-system rules | Official docs/MCP before UI work; tokens; reduced motion; accessibility; dependency governance | PASS — procedure in research R18 |

### Post-design re-check (after Phase 1) — PASS

| Principle | Design evidence |
|---|---|
| I | [contracts/runtime-gateway.md](./contracts/runtime-gateway.md) gateway algorithm (default deny, current grants per call, audit on allow and deny); provider credential use/decryption audit; [contracts/environment-runtime.md](./contracts/environment-runtime.md) container invariants (no socket, no mounts, no published ports, own network, cap-drop, Selkies hardening); host path confinement with `O_NOFOLLOW` + fd re-check ([contracts/resource-adapters.md](./contracts/resource-adapters.md)); secrets ciphertext-only and redaction ([data-model.md](./data-model.md)); MCP output validated as untrusted. |
| II | `agents` has no environment reference; deleting environments removes resources/grants only and lists affected agents (SC-014); `resource_scope` allows several resources per execution. |
| III | Agent runtime receives only a claim bundle and execution token; internal API route allowlist excludes all configuration/permission mutations; adapters only reachable via gateway (dependency-cruiser). |
| IV | Ports defined in contracts; Mastra limited to `apps/agent-runtime/src/engine/` with a direct-SDK fallback; capability/tool catalogs make new resource types additive. |
| V | Every interface in `contracts/` is a zod schema in `packages/contracts`; OpenAPI generated; persisted JSON columns validated on read/write. |
| VI | Execution FSM with only listed transitions; events in the same transaction as state; transcript checkpoint enables suspend/resume; `maxStalledCount: 0` + lease sweeper + restart recovery marks `interrupted`/`outcome_unknown`; idempotency keys. |
| VII | Event catalog in [contracts/websocket-protocol.md](./contracts/websocket-protocol.md); seq backfill; `visual.captured` and `input.activity` linked by ids; OTel trace ids on events. |
| VIII | Approval requests persisted with masked params and executed by the control plane with exactly the approved parameters after re-authorization; expiry = rejection; user control holds. |
| IX | SPA consumes only `/api` REST + `/api/ws`; authorization decisions rendered, never computed client-side. |
| X | Test matrix in [quickstart.md](./quickstart.md) (unit, integration, contract, security, secrets, E2E, perf) mapped to SCs. |

No unjustified violations. NON-NEGOTIABLE principles I and VIII have no deviations.

## Project Structure

### Documentation (this feature)

```text
specs/001-nexus-agent-os/
├── plan.md                        # This file
├── research.md                    # Phase 0: decisions, dependency register, ADR list, spikes
├── data-model.md                  # Phase 1: entities, fields, state machines, validation
├── quickstart.md                  # Phase 1: setup, test commands, validation scenarios
├── contracts/
│   ├── rest-api.md                # Frontend ↔ control plane REST
│   ├── websocket-protocol.md      # Real-time topics, event catalog, backfill
│   ├── runtime-gateway.md         # Agent runtime ↔ control plane (dispatch, internal API, Tool Gateway)
│   ├── environment-runtime.md     # Control plane ↔ env runtime; env-agent API; template manifest
│   └── resource-adapters.md       # Adapter interface; capability & tool catalogs; host bridge; MCP
├── checklists/requirements.md
└── tasks.md                       # Phase 2 task artifact generated by /speckit-tasks
```

### Source Code (repository root)

```text
apps/
├── web/                                   # React 19 + Vite + HeroUI v3 SPA
│   ├── src/
│   │   ├── app/                           # router, providers, layout, auth gate
│   │   ├── features/
│   │   │   ├── dashboard/  agents/  providers/  executions/  monitor/
│   │   │   ├── environments/  resources/  permissions/  approvals/
│   │   │   ├── history/  audit/  settings/  host-access/  integrations/
│   │   └── shared/                        # api client, ws client, query hooks, ui primitives, theme tokens
│   └── tests/                             # component tests (Vitest + Testing Library)
├── control-plane/                         # NestJS 11
│   ├── src/
│   │   ├── modules/
│   │   │   ├── auth/  settings/  providers/  agents/  tools/  memory/
│   │   │   ├── executions/                # submission, FSM orchestration, sweeper, recovery, retention
│   │   │   ├── gateway/                   # Tool Gateway: authorize → approve → dispatch → confirm
│   │   │   ├── permissions/  approvals/  resources/  leases/  audit/
│   │   │   ├── environments/              # client of environment-runtime; stream proxy
│   │   │   ├── adapters/                  # browser (Playwright CDP), desktop, env-fs, env-terminal, host, mcp
│   │   │   ├── realtime/                  # WS gateway, topic bus, backfill
│   │   │   ├── dashboard/  integrations/  host/
│   │   │   └── internal-api/              # runtime-facing API (route allowlist)
│   │   └── infra/                         # db (drizzle schema, migrations, seeds), queue, blob, crypto, redaction wiring, telemetry
│   └── test/{unit,integration}/
├── agent-runtime/
│   ├── src/
│   │   ├── worker/                        # BullMQ consumer, claim, heartbeat, control channel
│   │   ├── step-loop/                     # durable loop, limits, retries, suspension
│   │   ├── engine/                        # ReasoningEngine port; mastra adapter; direct-SDK fallback adapter
│   │   └── gateway-client/                # internal API client (contracts-validated)
│   └── test/{unit,integration}/
├── environment-runtime/
│   ├── src/{api,docker,networks,templates,capacity,events}/
│   └── test/integration/
└── host-bridge/                           # M3
    ├── src/{api,fs,terminal,confinement}/
    └── test/{unit,integration}/
packages/
├── contracts/                             # Zod 4 schemas + types: rest, ws, internal, environments, adapters, catalogs
├── domain/                                # pure logic: execution/env/approval FSMs, authorize(), limits, path confinement
├── redaction/                             # secret registry + pattern redactor
├── telemetry/                             # shared OpenTelemetry + pino setup
├── testkit/                               # scripted provider, fixtures, canary secrets, test MCP server, container helpers
└── config/                                # tsconfig, eslint, dependency-cruiser presets
images/
├── desktop-linux/                         # Dockerfile FROM baseimage-selkies@digest: XFCE, Chromium, xdotool, env-agent
└── env-agent/                             # TS source of the in-container agent
deploy/
└── compose.yaml                           # Postgres 18 + Redis 8 bound to 127.0.0.1
docs/
├── adr/                                   # ADR-0001 … ADR-0007 (research.md list)
└── frontend-integrations.md               # HeroUI MCP / design-resource discovery record
tests/
├── e2e/                                   # Playwright + axe
├── security/                              # permission matrix, isolation probes, traversal, CSRF/origin, secret canary
└── perf/                                  # SC-004/005/012 checks
```

**Structure Decision**: Multi-app monorepo. Each constitution layer maps to one deployable unit
(`web`, `control-plane`, `agent-runtime`, `environment-runtime`, `host-bridge`, plus the `env-agent`
inside the desktop image); shared, framework-free code lives in `packages/` (`contracts` for every
boundary, `domain` for pure rules). Resource adapters and observability are modules of the control plane
because the gateway that calls them must be the authorizer. Layer boundaries are enforced in CI by
dependency-cruiser.

## Delivery Milestones

| Milestone | Scope | Exit criteria |
|---|---|---|
| M0 Foundation | Monorepo, contracts package, DB + migrations, local auth, CI (typecheck/lint/depcruise/tests), ADRs 0001–0007, spikes S1–S4 | Spikes resolved (fallbacks applied if needed); `pnpm dev` runs an empty authenticated UI |
| M1 Core slice (Stories 1–3) | Providers, agents, global tools, executions + StepLoop + gateway, live timeline, environments create/start/stop, desktop+browser resources, Selkies monitor + captures, grants/revocation/audit | V1–V3 pass; SC-004/005/007/008 green; SC-006 core subset green (self-escalation, no-grant, revocation; host paths deferred) |
| M2 First release (Stories 4–7) | Approvals + policies, full env lifecycle + env terminal/filesystem, pause/resume, history filters, model capture, retention, dashboard, memory | V4–V7 pass; SC-009/010/012/013/014 green; SC-011 core subset green (provider, execution, platform-managed environment secrets); 10-user SC-001–003 study complete |
| M3 Extensions (Stories 8–9) | Host bridge (folders, restricted terminal), MCP Streamable HTTP integrations | V8–V9 pass; host-path SC-006 and host/MCP-secret SC-011 complete; full security suite green |

## Complexity Tracking

> Justified deviations from the constitution's "no microservices / no unneeded infrastructure" workflow
> rule and from the initial technology table. None touches Principles I or VIII.

| Violation / deviation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| 5 backend runtime units (control plane, agent runtime, environment runtime, env-agent, host bridge) instead of one service | Agent runtime separation is mandated; environment runtime confines the root-equivalent Docker socket away from the browser-facing process (Principle I); env-agent must run inside the container to drive its display; host bridge confines host privilege and only runs when enabled | One NestJS process holding the Docker socket, running the reasoning loop, and executing host operations would merge every privilege into the process that faces the browser and processes untrusted model output |
| Redis 8 + BullMQ alongside Postgres | Constitution's named queue; carries dispatch and the sub-second cancel channel to the separate runtime | Postgres-only queue is viable but deviates from the named direction with no first-release benefit |
| MinIO replaced by filesystem `BlobStore` (ADR-0003) | MinIO community edition is archived and unmaintained (Feb 2026), failing the constitution's maintenance check | Keeping MinIO violates the dependency-governance rule; running SeaweedFS/Garage adds a service the local-first release does not need |
| Langfuse not in the default stack (ADR-0004) | Self-hosted Langfuse v3 needs ClickHouse + S3 + workers (~4 vCPU / 16 GiB guidance), which competes with the reference machine's environments | Bundling it would break SC-012 headroom; OTel export to a user-run Langfuse keeps the option |
| Mastra used in a narrow role (no Mastra storage/memory/workflows) | Keeps one authoritative execution store (Principle VI) and keeps DB credentials out of the runtime (Principle III) | Full Mastra loop with its snapshot store splits state across two stores and requires runtime DB access |
