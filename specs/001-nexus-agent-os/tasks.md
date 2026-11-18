---

description: "Task list for NEXUS Agent Operating System — Core Platform"
---

# Tasks: NEXUS Agent Operating System — Core Platform

**Input**: Design documents from `/specs/001-nexus-agent-os/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/ (rest-api, websocket-protocol, runtime-gateway, environment-runtime, resource-adapters), quickstart.md; constitution at `.specify/memory/constitution.md`

**Tests**: INCLUDED. The constitution (Principle X) makes unit, integration, E2E, and negative/security tests mandatory, and plan.md / quickstart.md define the test matrix. Permission, isolation, lifecycle, and resource-access tests have the highest priority. Within each story, write tests first and confirm they fail before implementing.

**Organization**: Tasks are grouped by user story. Delivery milestones (plan.md): **M0** = Phases 1–2; **M1** = US1 + US2 + US3; **M2** = US4–US7 (plus the marked M2 increments inside US1); **M3** = US8–US9.

## Format: `- [ ] T### [P?] [US?] Description with file path`

- **[P]**: parallelizable (different files, no dependency on an incomplete task)
- **[USn]**: user story label (story phases only)
- Paths follow plan.md "Source Code" layout (monorepo: `apps/`, `packages/`, `images/`, `deploy/`, `docs/`, `tests/`)
- `contracts/*.md` means the design documents under `specs/001-nexus-agent-os/contracts/`; Zod schemas go in `packages/contracts/src/`
- Where a task says "quote", the constraint text is copied verbatim from `data-model.md` and MUST be enforced exactly (DB constraint and/or Zod schema)

## Cross-cutting rules for every task

- TypeScript `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`; no unjustified `any`; every boundary payload and persisted JSON column validated by a Zod schema from `packages/contracts`.
- Secrets only as ciphertext; every persisted or displayed string passes the redactor; no secret in logs.
- Agent runtime and web MUST NOT import `packages/domain/src/permissions` or any adapter code (dependency-cruiser rule from T010).
- Events are written in the same DB transaction as the state change they describe.

---

## Phase 1: Setup (M0 — Shared Infrastructure)

**Purpose**: Monorepo, tooling, local infrastructure, ADRs, and the four validation spikes (research R21) that open implementation.

- [X] T001 Create the pnpm + Turborepo monorepo root: `package.json` (workspaces, Node 24 engines, `packageManager`), `pnpm-workspace.yaml`, `turbo.json`, `.nvmrc` (24), `.gitignore`, and `.env.example` (NEXUS_DATA default `~/.local/share/nexus`, ports 7700 web / control-plane port, DB and Redis passwords) per quickstart §2
- [X] T002 [P] Create `packages/config/` with shared `tsconfig.base.json` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, ES2022), ESLint flat config preset (typescript-eslint strict-type-checked, `no-explicit-any` as error with inline-justification escape), and a shared Vitest config
- [X] T003 [P] Scaffold `apps/web/` (React 19 + Vite + TypeScript, Tailwind CSS v4, HeroUI v3, TanStack Router + Query, react-hook-form with zod resolver) with `package.json`, `vite.config.ts` (dev port 7700, proxy `/api` incl. WS to control plane), `index.html`, `src/main.tsx`
- [X] T004 [P] Scaffold `apps/control-plane/` (NestJS 11.1.x, `ws`, Drizzle ORM 0.45.x + drizzle-kit, BullMQ 6.x, pino, argon2) with `package.json`, `nest-cli.json`, `src/main.ts` binding to `127.0.0.1` only
- [X] T005 [P] Scaffold `apps/agent-runtime/` (BullMQ worker, `@mastra/core` 1.x non-`ee/` only, `@anthropic-ai/sdk`) with `package.json`, `src/main.ts`; it MUST NOT depend on Drizzle or any DB driver
- [X] T006 [P] Scaffold `apps/environment-runtime/` (dockerode 4.x, HTTP over Unix socket) with `package.json`, `src/main.ts`, folders `src/{api,docker,networks,templates,capacity,events}/`
- [X] T007 [P] Scaffold shared packages `packages/contracts/`, `packages/domain/`, `packages/redaction/`, `packages/telemetry/`, `packages/testkit/` each with `package.json`, `tsconfig.json`, `src/index.ts` (framework-free: no Nest/React imports in `contracts` and `domain`)
- [X] T008 Create `deploy/compose.yaml` with PostgreSQL 18 and Redis 8 bound to `127.0.0.1` only (passwords from `.env`), plus root scripts `infra:up` / `infra:down` in `package.json`
- [X] T009 Add root scripts in `package.json` and `turbo.json` pipelines for `dev`, `typecheck`, `lint`, `depcruise`, `test`, `test:integration`, `test:contracts`, `test:security`, `test:secrets`, `test:e2e`, `test:perf`, `db:migrate`, `images:build`, and `nexus retention:run` exactly as named in quickstart §2–§3
- [X] T010 Create `.dependency-cruiser.cjs` enforcing R20 boundaries: `apps/web` and `apps/agent-runtime` MUST NOT import `packages/domain/src/permissions` or `apps/control-plane/src/modules/adapters`; only `apps/control-plane/src/modules/gateway` may import `modules/adapters`; nothing imports Mastra `ee/` paths; `apps/agent-runtime` MUST NOT import `drizzle-orm`/`pg`
- [X] T011 [P] Create `.github/workflows/ci.yml` running install, `typecheck`, `lint`, `depcruise`, `test`, `test:contracts` on Node 24 (and current LTS), with Postgres/Redis services for integration
- [X] T012 [P] Write ADR-0001 (process topology, trust boundaries, threat model; research R1) in `docs/adr/0001-process-topology.md`
- [X] T013 [P] Write ADR-0003 (replace MinIO with filesystem `BlobStore`; R13) in `docs/adr/0003-blobstore-replaces-minio.md`
- [X] T014 [P] Write ADR-0004 (Langfuse as optional OTLP destination; NEXUS event store authoritative; R14) in `docs/adr/0004-observability-langfuse-optional.md`
- [X] T015 [P] Write ADR-0005 (topic WebSocket with sequence backfill; R6) in `docs/adr/0005-realtime-protocol.md`
- [X] T016 [P] Write ADR-0007 (permission enforcement at a single Tool Gateway; R11) in `docs/adr/0007-tool-gateway.md`
- [X] T017 [P] Verify and record HeroUI MCP server, `llms.txt` / `llms-full.txt`, and any consulted design resources (Amicro, Piixpal, Stick It Up: license + purpose per adoption) in `docs/frontend-integrations.md` per research R18 and the constitution's AI-tooling procedure

### Validation spikes (research R21 — run before dependent work; each records outcome and applied fallback)

- [X] T018 [P] Spike S1 (Mastra engine) in `apps/agent-runtime/spikes/s1-mastra/`: prove client-executed tools, abort, per-step usage, Anthropic options (adaptive thinking, effort, fallbacks), refusal stop reason, and raw request/response capture; write findings to `apps/agent-runtime/spikes/s1-mastra/RESULT.md` and, if it fails, flag fallback to direct-SDK adapters
- [X] T019 Write ADR-0002 (Mastra in client-tool mode behind `ReasoningEngine`; NEXUS-owned durable step loop, or fallback result from S1) in `docs/adr/0002-reasoning-engine.md` (depends on T018)
- [X] T020 Build a prototype desktop image `images/desktop-linux/Dockerfile` (FROM `ghcr.io/linuxserver/baseimage-selkies` pinned by tag + digest, XFCE, Chromium, xdotool) sufficient for spikes S2–S4
- [X] T021 [P] Spike S2 (Selkies proxy) in `apps/control-plane/spikes/s2-selkies-proxy/`: prove HTTP + WebSocket proxy through the control plane, view-only vs control tokens, on-demand encoding, quality mapping; record result and fallback (basic-auth view-only/control passwords) in `RESULT.md` there (depends on T020)
- [X] T022 [P] Spike S3 (Chromium CDP) in `images/desktop-linux/spikes/s3-cdp/`: prove sandboxed Chromium on the Selkies display and Playwright `connectOverCDP` through an env-agent WS proxy; record result and fallback (`--no-sandbox` with documented residual risk) in `RESULT.md` there (depends on T020)
- [X] T023 [P] Spike S4 (isolation) in `apps/environment-runtime/spikes/s4-isolation/`: prove a container on its own `nexus-env-<id>` bridge cannot reach NEXUS services, other environments, or the Docker socket; record result and fallback (`DOCKER-USER` iptables rules installed by setup) in `RESULT.md` there (depends on T020)
- [X] T024 Write ADR-0006 (desktop image, Selkies WebSocket mode behind control-plane proxy, Chromium sandbox decision, licensing; R7, R9) in `docs/adr/0006-desktop-image-and-streaming.md` (depends on T021, T022, T023)

**Checkpoint**: Monorepo builds empty; spikes resolved (fallbacks chosen); ADRs 0001–0007 written.

---

## Phase 2: Foundational (M0 — Blocking Prerequisites)

**Purpose**: Core infrastructure every story depends on: contracts base, database + migrations, crypto/redaction, local auth, audit, realtime skeleton, test kit, web shell. `pnpm dev` ends this phase with an empty authenticated UI.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete.

### Tests for Foundational (write first, expect FAIL)

- [X] T025 [P] Unit tests for the redactor (secret registry + pattern redactor, canary strings, nested JSON, long text) in `packages/redaction/test/redactor.test.ts`
- [X] T026 [P] Unit tests for AES-256-GCM encrypt/decrypt with `key_version`, tamper detection, key rotation read path in `apps/control-plane/test/unit/crypto.test.ts`
- [X] T027 [P] Security tests for CSRF / Origin / Host / DNS-rebinding guard (`403 FORBIDDEN_ORIGIN`, missing `X-Nexus-CSRF: 1`) and unauthenticated access (`401 UNAUTHENTICATED`) over every route group in `tests/security/csrf-origin.test.ts`
- [X] T028 [P] Integration test for auth flow (setup only while zero `local_users` rows → `409` afterwards; login rate-limit; logout; idle 12 h / absolute 7 d expiry) with Postgres via Testcontainers in `apps/control-plane/test/integration/auth.test.ts`
- [X] T029 [P] Integration test proving `audit_records` is append-only (DB role has no `UPDATE`/`DELETE`; trigger rejects them) in `apps/control-plane/test/integration/audit-append-only.test.ts`

### Contracts and domain base

- [X] T030 [P] Create Zod 4 error/pagination base in `packages/contracts/src/rest/common.ts`: RFC 9457 problem+json `{ type, title, status, code, detail, issues?, context? }`, the stable error-code enum from `contracts/rest-api.md` (UNAUTHENTICATED … INTEGRATION_UNREACHABLE), cursor pagination `{ items, nextCursor }`, `ifVersion` concurrency, `409 CONFIRMATION_REQUIRED` context `{ affected, confirmToken }`
- [X] T031 [P] Create the full capability catalog (15 keys with resourceType, access, sensitivity, defaultRequiresApproval, milestone exactly as in `contracts/resource-adapters.md`) in `packages/contracts/src/catalog/capabilities.ts`
- [X] T032 [P] Create the built-in tool catalog (key, kind `global|resource|mcp`, capability, input JSON Schema, `produces_visual`, `safe_to_retry`, `sensitive_params`) for every row in `contracts/resource-adapters.md` "Tool catalog" in `packages/contracts/src/catalog/tools.ts`
- [X] T033 [P] Create WS envelope schemas (`ClientFrame`, `ServerFrame`, `Topic`, close codes 4401/4403/4408/4429/1012) in `packages/contracts/src/ws/envelope.ts`
- [X] T034 [P] Create all execution event type schemas (every `type` row in `contracts/websocket-protocol.md` with common fields `id, executionId, seq, type, at, actor, stepId?, toolInvocationId?, resourceId?, visualCaptureId?, approvalRequestId?, traceId?`) in `packages/contracts/src/ws/events.ts`
- [X] T035 [P] Create `UserSettings` Zod schema in `packages/contracts/src/rest/settings.ts` quoting data-model defaults: `monitoring_quality` enum `low | balanced | high` default `balanced`; `resource_wait_limit_s` int | null default 600; `approval_expiry_s` int | null default null; `retention_execution_days` int | null default null; `retention_visual_days` int default 30; `retention_model_capture_days` int default 30; `model_capture_enabled` bool default true
- [X] T036 [P] Create UUIDv7 id helper and shared branded id types in `packages/domain/src/ids.ts`
- [X] T037 Implement the secret registry + pattern redactor (registered secrets replaced everywhere, bearer/API-key patterns, JSON-deep traversal) in `packages/redaction/src/index.ts`
- [X] T038 [P] Implement shared OpenTelemetry + pino setup (trace id propagation, redaction hook on log serializers) in `packages/telemetry/src/index.ts`

### Database and infrastructure (control plane)

- [X] T039 Set up Drizzle config, migration runner, and `nexus` schema bootstrap in `apps/control-plane/src/infra/db/{client.ts,migrate.ts}` and `apps/control-plane/drizzle.config.ts`; wire `pnpm db:migrate`
- [X] T040 Create Drizzle schema + migration for `local_users` (`passphrase_hash` argon2id; exactly one row in first release), `sessions` (`token_hash` SHA-256; idle timeout 12 h, absolute 7 d configurable), and `user_settings` (fields per T035) in `apps/control-plane/src/infra/db/schema/identity.ts`
- [X] T041 Create Drizzle schema + migration for `audit_records` (id, at, actor_kind `user|agent|platform`, actor_id, action, target_kind, target_id, execution_id with NO FK, outcome `success|denied|failed`, details redacted jsonb) with a DB role lacking `UPDATE`/`DELETE` and a trigger rejecting them, in `apps/control-plane/src/infra/db/schema/audit.ts`
- [X] T042 Create Drizzle schema + migration for `blobs` (kind `visual_capture|model_capture|tool_output|tool_params`, storage_key, content_type, size_bytes, sha256, created_at, delete_after) in `apps/control-plane/src/infra/db/schema/blobs.ts`
- [X] T043 [P] Implement AES-256-GCM crypto service (`encrypt`/`decrypt` with `key_version`, key file generated under `$NEXUS_DATA` mode 0600) in `apps/control-plane/src/infra/crypto/crypto.service.ts`
- [X] T044 [P] Implement the `BlobStore` port and filesystem adapter under `$NEXUS_DATA/blobs` (write-then-rename, sha256 integrity, delete-file-then-row, orphan sweeper hook) in `apps/control-plane/src/infra/blob/blob-store.ts`
- [X] T045 [P] Implement environment/config loading with Zod validation (NEXUS_DATA, ports, DB/Redis URLs, allowed loopback origins) in `apps/control-plane/src/infra/config/config.ts`
- [X] T046 [P] Implement Redis + BullMQ connection module (queue `executions`, pub/sub channel `nexus:execution-control`) in `apps/control-plane/src/infra/queue/queue.module.ts`
- [X] T047 Implement the redaction wiring (registers decrypted secrets with the redactor, exposes `redact()` for persistence/serialization) in `apps/control-plane/src/infra/redaction/redaction.module.ts`

### Control-plane cross-cutting modules

- [X] T048 Implement Zod validation pipe, problem+json exception filter, and stable error classes in `apps/control-plane/src/common/{zod-validation.pipe.ts,problem-json.filter.ts,errors.ts}`
- [X] T049 Implement the origin/host/CSRF guard (loopback origins from config, `X-Nexus-CSRF: 1` on mutating requests → `403 FORBIDDEN_ORIGIN`) in `apps/control-plane/src/common/origin-csrf.guard.ts`
- [X] T050 Implement `auth` module: `GET /auth/state`, `POST /auth/setup` (passphrase ≥ 12 chars, only while no user exists), `POST /auth/login` (rate-limited), `POST /auth/logout`, argon2id hashing, hashed session tokens, `nexus_session` cookie (HttpOnly, SameSite=Strict), global session guard exempting only `/health`, `/auth/state`, `/auth/setup`, `/auth/login` in `apps/control-plane/src/modules/auth/`
- [X] T051 [P] Implement `settings` module (`GET /settings`, `PATCH /settings` partial `UserSettings`) in `apps/control-plane/src/modules/settings/`
- [X] T052 Implement `audit` service (`record()` with redaction, always in caller's transaction when given one) in `apps/control-plane/src/modules/audit/audit.service.ts`
- [X] T053 [P] Implement `GET /health` (`{ status, version, components: {db, redis, envRuntime, hostBridge?} }`) in `apps/control-plane/src/modules/health/`
- [X] T054 Implement the realtime module skeleton: `GET /api/ws` upgrade with session cookie + Origin check (close `4401`/`4403`), topic bus, subscribe/unsubscribe/ping frames, 15 s server ping / 45 s silence close (`4408`), max 200 subscriptions (`4429`), non-execution topic `snapshot` on subscribe, in `apps/control-plane/src/modules/realtime/`
- [X] T055 Implement execution-topic backfill in the realtime module: on `subscribe` with `afterSeq`, send persisted events with `seq > n` in order, then `backfill_complete { lastSeq }`, buffer and de-duplicate live events by `seq` (reads `execution_events`; works once US1 creates the table) in `apps/control-plane/src/modules/realtime/backfill.service.ts`
- [X] T056 Implement catalog seeding (capability catalog, tools rows from T032, default approval-policy seeds, bundled model price list) run by `pnpm db:migrate` in `apps/control-plane/src/infra/db/seeds/index.ts`

### Test kit

- [X] T057 [P] Implement the scripted model provider (replays deterministic tool-call sequences from `packages/testkit/scripts/*.json`; enabled by `NEXUS_DEV_SCRIPTED_PROVIDER=1`) in `packages/testkit/src/scripted-provider.ts`
- [X] T058 [P] Implement testkit fixtures: canary secrets, Postgres/Redis Testcontainers helpers, authenticated API client with CSRF header, WS test client in `packages/testkit/src/{canary.ts,containers.ts,api-client.ts,ws-client.ts}`

### Web shell

- [X] T059 Implement design tokens (color, type, spacing, radii, shadows; light/dark; `prefers-reduced-motion`) in `apps/web/src/shared/theme/tokens.css` and HeroUI/Tailwind theme wiring in `apps/web/src/shared/theme/index.ts`
- [X] T060 [P] Implement the typed REST client (CSRF header, problem+json error mapping, contracts-validated responses) in `apps/web/src/shared/api/client.ts`
- [X] T061 [P] Implement the WebSocket client (topic subscribe, reconnect with exponential backoff 0.5 s → 10 s with jitter, per-execution `seq` tracking, gap fill via `GET /executions/:id/events?afterSeq`, "Reconnecting…" state) in `apps/web/src/shared/ws/client.ts`
- [X] T062 [P] Implement reusable loading / empty / error / success state components and a page-level layout (config / execution / monitoring areas) in `apps/web/src/shared/ui/states/`; every feature view MUST consume these explicit states (FR-062)
- [X] T063 Implement app shell: TanStack Router routes, providers (Query, WS), layout with nav, auth gate (first-run passphrase setup page, login page) in `apps/web/src/app/{router.tsx,providers.tsx,layout.tsx,auth-gate.tsx}` and `apps/web/src/features/settings/auth/`
- [X] T064 Add `pnpm dev` orchestration (control-plane, agent-runtime, environment-runtime, web) and verify an empty authenticated UI renders at `http://127.0.0.1:7700` — document in `apps/web/README.md`

**Checkpoint**: Foundation ready — `pnpm infra:up && pnpm db:migrate && pnpm dev` shows an authenticated empty UI; foundational tests pass; user stories may begin.

---

## Phase 3: User Story 1 — Create an agent and run a task with live, structured progress (Priority: P1) 🎯 MVP

**Goal**: User stores a provider credential, creates an agent, submits a task, and watches a live structured timeline (global tools only: `clock.now`, `calculator.evaluate`) through to a result; can cancel; run appears in history.

**Independent Test**: Quickstart V1 — configure provider (scripted or Anthropic), create an agent with only resource-free tools, submit a task, verify live timeline (`queued → initializing → running`, separate `tool.requested` / `tool.succeeded`), final result, cancel stops the run ≤ 5 s, submission rejected with `PROVIDER_CREDENTIAL_MISSING` after credential deletion.

### Tests for User Story 1 (write first, expect FAIL) ⚠️

- [X] T065 [P] [US1] Unit tests for the execution state machine (only the transitions listed in data-model "Execution state machine"; invalid → `INVALID_TRANSITION`; terminal states `completed|failed|cancelled|interrupted`) in `packages/domain/test/executions/state-machine.test.ts`
- [X] T066 [P] [US1] Unit tests for `validateSubmission` (agent `enabled`, credential `valid`, model `available`, every assigned resource tool has a covering grant → specific `422` codes `AGENT_DISABLED|AGENT_MISCONFIGURED|PROVIDER_CREDENTIAL_MISSING|MODEL_UNAVAILABLE|PERMISSION_MISSING`) in `packages/domain/test/executions/validate-submission.test.ts`
- [X] T067 [P] [US1] Unit tests for limit evaluation (max steps / duration / spend → `limit.reached`) and cost estimation from the price list in `packages/domain/test/executions/limits.test.ts` and `packages/domain/test/pricing/cost.test.ts`
- [X] T068 [P] [US1] Unit tests for agent status derivation (`disabled` if `!enabled`; else `misconfigured` if credential missing/invalid or model unavailable; else `enabled`) and for the safe-math `calculator.evaluate` parser (no `eval`; injection strings rejected) in `packages/domain/test/agents/status.test.ts` and `apps/control-plane/test/unit/calculator.test.ts`
- [X] T069 [P] [US1] Contract tests: every REST response for providers/agents/executions, every WS event type, every internal-API payload, and the `ModelProvider` registry contract with Anthropic, OpenAI-compatible, and a fake third adapter validates against `packages/contracts` (OpenAPI generated) in `apps/control-plane/test/integration/contracts-us1.test.ts`
- [X] T070 [P] [US1] Integration test for the Tool Gateway idempotency (same `idempotencyKey` never re-executes; `outcome_unknown` → `failed OUTCOME_UNKNOWN`), execution gate (cancel requested → `cancelled`; limits → `failed LIMIT_REACHED`), and tool-resolution denial in `apps/control-plane/test/integration/gateway-global-tools.test.ts`
- [X] T071 [P] [US1] Integration test for the StepLoop with the scripted provider against the real control plane + Postgres + Redis: claim → steps → tool calls → finish; provider retries reported via `/retry` with at most 3 retries after the initial request and 1 s → 2 s → 4 s backoff; transcript checkpoint conflict `409 VERSION_CONFLICT`, in `apps/agent-runtime/test/integration/step-loop.test.ts`
- [X] T072 [P] [US1] Integration test for cancellation latency (no new agent action starts > 5 s after cancel; in-flight model request aborted ≤ 1 s) in `apps/agent-runtime/test/integration/cancel.test.ts` (SC-008)
- [X] T073 [P] [US1] Security test that the internal API exposes no route reading or modifying grants, approval policies, agent config, credentials, environments, or resources (route allowlist), and that the execution token is bound to one execution + runner and revoked at terminal state, in `tests/security/internal-api-allowlist.test.ts`
- [X] T074 [P] [US1] E2E (Playwright + axe) for V1: add provider → create agent → run task → live timeline → cancel → delete credential → `PROVIDER_CREDENTIAL_MISSING`, in `tests/e2e/us1-agent-run.spec.ts`

### Contracts (US1)

- [X] T075 [P] [US1] Create provider contracts in `packages/contracts/src/rest/providers.ts` plus the shared `ModelProvider` extension contract/registry: `ProviderCredential` `{id, kind, label, baseUrl, secretHint, status, statusReason, sendsDataExternally, lastVerifiedAt}`, create/patch bodies, `ModelCatalogEntry`, pricing patch; initial `kind` values `anthropic | openai_compatible`; `label` 1–80 chars, unique per owner; `base_url` required for `openai_compatible`; https or loopback http only; `secret_hint` last 4 chars only
- [X] T076 [P] [US1] Create agent contracts in `packages/contracts/src/rest/agents.ts`: `AgentCreate`, `Agent`, `AgentSummary`, `AgentAccess`; quote: `name` 1–80 chars, unique per owner among non-deleted; `description` ≤ 2,000 chars; `instructions` ≤ 100,000 chars; `model_settings` `{ effort: low|medium|high|xhigh|max, maxOutputTokens, thinkingDisplay: omitted|summarized, refusalFallback: bool }`; `memory_mode` enum `none | persistent`; `limit_max_steps` 1–500, default 50; `limit_max_duration_s` 10–86,400, default 1,800; `limit_max_spend_usd` numeric(10,4) | null (null = no spend limit); `version` for `ifVersion`
- [X] T077 [P] [US1] Create execution contracts in `packages/contracts/src/rest/executions.ts`: submit body `{ task, resourceScope? }` (quote: `task` 1–20,000 chars), `ExecutionSummary`, `ExecutionDetail`, `ExecutionStep`, `ToolInvocation`, `activity` enum `idle | thinking | requesting_tool | executing | waiting_for_approval | waiting_for_resource | held_by_user | finished`
- [X] T078 [P] [US1] Create internal-API contracts in `packages/contracts/src/internal/{claim.ts,gateway.ts,job.ts}`: `ExecutionJob`, `ClaimBundle`, `ToolManifestEntry`, heartbeat, `StepCompletion`, `TranscriptEntry`, `RuntimeEvent` (only `agent.message`, `execution.activity_changed`), `ToolCallRequest`/`ToolCallResponse`, `FinishRequest` exactly as in `contracts/runtime-gateway.md`

### Domain logic (US1)

- [X] T079 [P] [US1] Implement the execution state machine (`transition(from, to, reason)` throwing `INVALID_TRANSITION`) in `packages/domain/src/executions/state-machine.ts`
- [X] T080 [P] [US1] Implement `validateSubmission` in `packages/domain/src/executions/validate-submission.ts`
- [X] T081 [P] [US1] Implement limit evaluation and cost estimation (`estCostUsd` from input/output/cache-read prices; `price_source` aware) in `packages/domain/src/executions/limits.ts` and `packages/domain/src/pricing/cost.ts`
- [X] T082 [P] [US1] Implement agent status derivation in `packages/domain/src/agents/status.ts`
- [X] T083 [P] [US1] Implement the tool-invocation state machine (`requested → denied | awaiting_approval | held | executing → succeeded | failed | outcome_unknown | cancelled | rejected`) in `packages/domain/src/executions/tool-invocation-machine.ts`

### Database (US1)

- [X] T084 [US1] Create Drizzle schema + migration for `provider_credentials` and `model_catalog_entries` in `apps/control-plane/src/infra/db/schema/providers.ts`; quote: `secret_ciphertext, key_version` (bytea, int; null allowed for keyless local endpoints); `status` enum `unverified | valid | invalid`; `model_id` unique per credential; price columns numeric(10,4) | null; `price_source` enum `published | user | none`; cascade delete of catalog entries
- [X] T085 [US1] Create Drizzle schema + migration for `agents`, `tools`, `agent_tool_assignments` in `apps/control-plane/src/infra/db/schema/agents.ts`; quote: NO environment FK on agents (FR-003); `provider_credential_id` set null on credential delete; `agents.status` enum `enabled | disabled | misconfigured`; `status_reasons` jsonb string[]; `deleted_at` soft delete; `tools.kind` enum `global | resource | mcp`; `tools.key` unique; `input_schema` JSON Schema; `sensitive_params` JSON pointers; PK `(agent_id, tool_id)`
- [X] T086 [US1] Create Drizzle schema + migration for `executions`, `execution_events`, `transcript_entries`, `execution_steps`, `tool_invocations` in `apps/control-plane/src/infra/db/schema/executions.ts`; quote: `execution_events` insert-only, `seq` bigint unique per execution and gap-free; `transcript_entries` PK `(execution_id, version)`, append-only, version must equal `transcript_version + 1`; `tool_invocations.idempotency_key` unique `executionId:toolCallId`; `result_summary` ≤ 32 KB with `truncated`; `params_blob_id` when params exceed 64 KB; `result_blob_id` full output 10 MB cap; execution `task` 1–20,000 chars redacted; event cascade on execution delete
- [X] T087 [US1] Create Drizzle schema + migration for `permission_grants` (required so `validateSubmission` and the gateway can read grants; US3 adds writes) in `apps/control-plane/src/infra/db/schema/permissions.ts`; quote: `target_kind` enum `resource | tool`; `capabilities` jsonb string[] non-empty; unique active grant per (agent, resource) or (agent, tool); active = `revoked_at IS NULL`; `granted_by`/`revoked_by` enum `user`
- [X] T088 [US1] Create the `resources` Drizzle schema + migration (needed for resource-bound tool resolution and grants) in `apps/control-plane/src/infra/db/schema/resources.ts`; quote: `type` enum `desktop | browser | terminal | filesystem | host_filesystem | host_terminal | mcp_server`; `origin_kind` enum `environment | host | integration | manual`; `status` enum `available | unavailable | disconnected | unauthorized`; `exclusive` bool; `capabilities` subset of the type's catalog; `deleted_at` soft delete

### Control plane — providers, agents, tools (US1)

- [X] T089 [US1] Implement `providers` module: CRUD per `contracts/rest-api.md` (write-only secret encrypted via T043, `secret_hint`, `sends_data_externally` derived: `anthropic` → true; `openai_compatible` → false only if base URL is loopback), `POST /providers/:id/verify`, `DELETE` returning `{ affectedAgents[] }` and re-evaluating agent status, audit records for create/update/delete and credential verification/use/decryption, in `apps/control-plane/src/modules/providers/`
- [X] T090 [US1] Implement provider verification and model-catalog refresh (`GET /providers/:id/models?refresh=true`, `available` from models endpoint, `PATCH …/pricing`, bundled price seeding, `price_source`) for Anthropic and OpenAI-compatible endpoints in `apps/control-plane/src/modules/providers/{verifiers/,model-catalog.service.ts}`
- [X] T091 [US1] Implement `agents` module: create/list/get/patch (`ifVersion` → `409 VERSION_CONFLICT`), enable/disable (`runningExecutions: cancel|let_finish`), delete (`?deleteHistory`, `409 AGENT_HAS_ACTIVE_EXECUTIONS`, soft delete keeping history snapshot), status re-evaluation on credential/model change, `GET /agents/:id/access` returning tools + authorized resources + capabilities (FR-006), in `apps/control-plane/src/modules/agents/`
- [X] T092 [P] [US1] Implement `tools` module: `GET /tools` with kind, resourceType, capability `{key, access, sensitivity}` (FR-039) in `apps/control-plane/src/modules/tools/`

### Control plane — executions, gateway, internal API (US1)

- [X] T093 [US1] Implement the execution event writer (allocates gap-free `seq` via `last_seq`, writes event + state change in one transaction, redacts payload, publishes to the topic bus after commit) in `apps/control-plane/src/modules/executions/event-writer.service.ts`
- [X] T094 [US1] Implement `executions` module submission: `POST /agents/:id/executions` → `422` rejections via `validateSubmission`, `202 { executionId, state: "queued" }`, `agent_snapshot` and `limits` snapshot, `resource_scope` default, enqueue BullMQ `start` job (`jobId = <executionId>:<kind>:<transcriptVersion>`, `attempts: 1`, no secrets/task in payload), `execution.state_changed` events for `queued → initializing`, in `apps/control-plane/src/modules/executions/executions.service.ts`
- [X] T095 [US1] Implement execution queries: `GET /executions` (summary), `GET /executions/:id` (detail incl. `lastSeq`, `usage`), `GET /executions/:id/events?afterSeq&limit`, `GET /executions/:id/steps`, `GET /executions/:id/tool-invocations` (params masked, results truncated with flag) in `apps/control-plane/src/modules/executions/executions.controller.ts`
- [X] T096 [US1] Implement cancellation: `POST /executions/:id/cancel` (idempotent for terminal states), set `cancel_requested_at`, publish `{ executionId, signal: "cancel" }` on `nexus:execution-control`, heartbeat returns authoritative `controls.cancel`, `queued → cancelled` direct path, in `apps/control-plane/src/modules/executions/cancel.service.ts`
- [X] T097 [US1] Implement the internal API server (HTTP over Unix socket `$NEXUS_DATA/run/control-plane-internal.sock` mode `0600`, runtime service token for `claim`, per-execution token afterwards, route allowlist) in `apps/control-plane/src/modules/internal-api/internal-api.server.ts`
- [X] T098 [US1] Implement internal routes per `contracts/runtime-gateway.md` §3: `claim` (`409 NOT_CLAIMABLE`; builds `ClaimBundle` with decrypted key registered with the redactor and ONLY assigned-and-usable tools, and writes a redacted persisted audit record for credential use/decryption), `heartbeat` (lease TTL 15 s, controls, limits left), `steps`, `steps/:id/retry`, `steps/:id/complete` (cost, `limitReached`), `transcript` (optimistic version), `events` (only `agent.message`, `execution.activity_changed`), `tool-calls` (poll `GET …/:idempotencyKey`), `finish`, in `apps/control-plane/src/modules/internal-api/routes/`
- [X] T099 [US1] Implement the Tool Gateway per `contracts/runtime-gateway.md` §4 steps 1–9 (idempotency; execution gate; record `requested`; tool resolution; input validation against `inputSchema`; resource resolution + `RESOURCE_AMBIGUOUS`; authorize via an `Authorizer` port — US1 binds a global-tools-only authorizer that allows only assigned global tools and denies everything else by default; execute; return confirmed result) with `tool.requested`/`tool.authorized`/`tool.executing`/`tool.succeeded`/`tool.failed`/`tool.denied` events, in `apps/control-plane/src/modules/gateway/gateway.service.ts`
- [X] T100 [P] [US1] Implement global-tool executors `clock.now` (`{ timezone? }`) and `calculator.evaluate` (safe math parser, no eval) in `apps/control-plane/src/modules/gateway/global-tools/{clock.ts,calculator.ts}`
- [X] T101 [US1] Implement execution lifecycle orchestration for dispatch: lease/heartbeat tracking (`runner_id`, `runner_lease_expires_at`), `initializing → running`, limit enforcement on `steps/complete` (`limit.reached`, `failed LIMIT_REACHED`), `completed`/`failed` on `finish`, activity changes (`thinking | requesting_tool | executing | finished`), in `apps/control-plane/src/modules/executions/lifecycle.service.ts`
- [X] T102 [US1] Implement realtime topics for US1: `execution:<id>` live publish after commit, `executions` summary deltas, in `apps/control-plane/src/modules/realtime/topics/{execution.topic.ts,executions.topic.ts}`

### Agent runtime (US1)

- [X] T103 [US1] Implement the gateway client (internal API over Unix socket, contracts-validated, execution-token handling, never logs `apiKey` or tool outputs at info level) in `apps/agent-runtime/src/gateway-client/client.ts`
- [X] T104 [US1] Implement the BullMQ worker (`maxStalledCount: 0`, claim, heartbeat every few seconds, control-channel subscription for fast cancel) in `apps/agent-runtime/src/worker/{worker.ts,heartbeat.ts,control-channel.ts}`
- [X] T105 [US1] Define the `ReasoningEngine` port (stream step, client-executed tool requests, abort signal, usage, stop reasons incl. `refusal`, capture hook) in `apps/agent-runtime/src/engine/port.ts`
- [X] T106 [US1] Implement the Mastra `ReasoningEngine` adapter (client-tool mode only; no Mastra storage/memory/workflows) honoring the S1 result in `apps/agent-runtime/src/engine/mastra/` (depends on T018)
- [X] T107 [P] [US1] Implement the direct `@anthropic-ai/sdk` fallback adapter (SDK auto-retry disabled; refusal fallback; effort/thinking options) in `apps/agent-runtime/src/engine/anthropic-direct/`
- [X] T108 [P] [US1] Implement the OpenAI-compatible adapter (local endpoints such as Ollama) in `apps/agent-runtime/src/engine/openai-compatible/`
- [X] T109 [P] [US1] Implement the scripted-provider adapter wired to `packages/testkit` for deterministic runs and register it as the fake third `ModelProvider` adapter used by the extensibility contract test in `apps/agent-runtime/src/engine/scripted/`
- [X] T110 [US1] Implement the durable `StepLoop` (checks heartbeat controls and limits before each model call; aborts in-flight request ≤ 1 s on cancel; sends parallel tool calls to the gateway concurrently and returns all results in one message; reports each provider retry via `/retry`, allowing at most 3 retries after the initial request with 1 s → 2 s → 4 s exponential backoff capped at 5 s; checkpoints transcript after each step; never executes tools itself; `finish` outcomes) in `apps/agent-runtime/src/step-loop/step-loop.ts`
- [X] T111 [US1] Implement runtime-side redaction of captures before sending and request/response `capture` in `StepCompletion` in `apps/agent-runtime/src/step-loop/capture.ts`

### Frontend (US1)

- [X] T112 [P] [US1] Implement providers settings UI (list, add credential with write-only secret field, masked `••••abcd`, status `valid|invalid|unverified`, "sends data to external service" notice before first use per FR-011, verify, delete showing affected agents) in `apps/web/src/features/providers/`
- [X] T113 [P] [US1] Implement agents UI (list with status chips, create/edit form via react-hook-form + contracts schemas: name, description, instructions, provider, model, model settings, memory mode, limits, tool selection with global-vs-resource distinction; enable/disable dialog with cancel/let-finish choice; delete) in `apps/web/src/features/agents/`
- [X] T114 [US1] Implement the run-task dialog and executions detail page: task input, immediate navigation to execution id, state/activity indicator (thinking / requesting tool / executing / waiting / finished), live timeline from WS `execution:<id>` with `seq` de-dup and backfill, separate `tool.requested` and `tool.succeeded|failed` entries, result, timestamps, duration, steps, cancel button, in `apps/web/src/features/executions/`
- [X] T115 [US1] Wire TanStack Query cache updates from WS `executions` and `execution:<id>` topics and handle all loading/empty/error states for providers/agents/executions views in `apps/web/src/features/executions/live-cache.ts`

**Checkpoint**: US1 independently functional — V1 passes with the scripted provider; SC-003 (state clarity) and SC-008 (cancel ≤ 5 s) automated checks green.

### US1 extensions delivered in M2 (do after the M1 checkpoint; FR-004)

- [X] T116 [US1] Create Drizzle schema + migration for `agent_memory_items` in `apps/control-plane/src/infra/db/schema/memory.ts`; quote: `content` ≤ 4,000 chars, redacted; only exists for `memory_mode = persistent`; cascade on agent hard delete
- [X] T117 [US1] Implement `memory` module: `GET /agents/:id/memory`, `DELETE /agents/:id/memory`, `DELETE /agents/:id/memory/:itemId` and global tools `memory.save` / `memory.search` (offered only if `memory_mode=persistent`, executed through the gateway like any tool; `memory.save` not safe to retry) in `apps/control-plane/src/modules/memory/`
- [X] T118 [P] [US1] Implement the memory view/clear UI on the agent page in `apps/web/src/features/agents/memory/`
- [X] T119 [P] [US1] Integration test: persistent memory saved in one execution is returned in the next `ClaimBundle.agent.memoryItems`; `memory_mode=none` offers no memory tools, in `apps/control-plane/test/integration/memory.test.ts`

---

## Phase 4: User Story 2 — Provision a desktop environment and watch the agent work in it (Priority: P1)

**Goal**: User creates and starts an isolated Linux desktop environment; its desktop and browser appear as resources; agent browses; Live Monitor shows live desktop view, the active resource, input overlay, timeline ↔ screenshot linking, screenshot fallback, and timeline-only layout for non-visual runs.

**Independent Test**: Quickstart V2 — provision environment, confirm Desktop + Browser resources `available`, grant an agent access (via test fixture or US3 API), submit a browsing task, verify live view, "In use" label, timeline ↔ capture linking, fallback within 5 s, no stream when unviewed, timeline-only layout for global-tool runs.

### Tests for User Story 2 (write first, expect FAIL) ⚠️

- [X] T120 [P] [US2] Unit tests for the environment state machine (all transitions in data-model "Environment state machine") in `packages/domain/test/environments/state-machine.test.ts`
- [X] T121 [P] [US2] Integration tests for the environment runtime against real Docker: create/start/stop/delete, capacity check `409 CAPACITY_INSUFFICIENT`, container invariants (own bridge, no published ports, no socket, no host bind mounts, `CapDrop: ALL`, `no-new-privileges`, `PidsLimit`, `Memory == MemorySwap`, `ShmSize ≥ 1 GB`, hardening env) in `apps/environment-runtime/test/integration/lifecycle-and-invariants.test.ts`
- [X] T122 [P] [US2] Security isolation probes: from inside a desktop container, NEXUS core services, other environments, and the Docker socket are unreachable; the runtime API offers no way to mount, publish ports, or join other networks, in `tests/security/env-isolation.test.ts`
- [X] T123 [P] [US2] Integration tests for `env-agent` (bearer auth constant-time, `/health`, `/desktop/screenshot`, `/desktop/input` bounds + rate limit ≤ 50/s + text ≤ 10,000 chars, `/browser/cdp` proxy, `/browser/ensure`) in `images/env-agent/test/env-agent.test.ts`
- [X] T124 [P] [US2] Integration tests for the exclusive-resource lease (partial unique index on `resource_id WHERE released_at IS NULL`; second execution waits in `queued` with reason "waiting for resource"; wait-limit exceeded → `failed`) in `apps/control-plane/test/integration/leases.test.ts`
- [X] T125 [P] [US2] Integration tests for the browser and desktop adapters + after-action capture correlation (`visual.captured`, `input.activity`, `visual_captures.tool_invocation_id`/`event_id`) in `apps/control-plane/test/integration/adapters-visual.test.ts`
- [X] T126 [P] [US2] Integration test for the stream proxy (session cookie + stream token required; `view` vs `control` modes; control requires authorized take-control; unauthorized requests rejected) in `apps/control-plane/test/integration/stream-proxy.test.ts`
- [X] T127 [P] [US2] E2E for V2 (core acceptance scenario with scripted provider; axe on monitor; timeline ↔ capture selection both directions; fallback banner; timeline-only layout) in `tests/e2e/us2-live-monitor.spec.ts`
- [X] T128 [P] [US2] Performance checks: event commit → UI ≤ 2 s p95 (SC-004); under the SC-005 fixed profile (reference Linux machine, loopback, 1280×720, `balanced`, one visual session, no proxy), live-view lag ≤ 1 s and screenshot fallback ≤ 5 s, in `tests/perf/events-and-stream.test.ts`

### Contracts and domain (US2)

- [X] T129 [P] [US2] Create environment contracts in `packages/contracts/src/environments/{rest.ts,runtime-api.ts,env-agent.ts,manifest.ts}`: `EnvironmentCreate`, `EnvEndpoints`, `DesktopInput`, `TemplateManifest` (first template `linux-desktop` 1.0.0: cpuCores min 1 max 8 default 2; memoryMb min 2048 max 16384 default 4096; resolution default 1280×720; exposes desktop M1, browser M1, terminal M2, filesystem M2 root `/config/workspace`), env-agent request/response schemas
- [X] T130 [P] [US2] Create resource, stream-session, capture contracts in `packages/contracts/src/rest/{resources.ts,streams.ts,captures.ts}` (`ResourceSummary`, `ResourceDetail`, `VisualCapture`, `{ streamPath, token, expiresAt, quality }`)
- [X] T131 [P] [US2] Implement the environment state machine in `packages/domain/src/environments/state-machine.ts`
- [X] T132 [P] [US2] Implement `GrantRestrictions` URL matching helpers (`urlAllow`/`urlDeny` host globs, http/https only) in `packages/domain/src/permissions/url-restrictions.ts`

### Database (US2)

- [X] T133 [US2] Create Drizzle schema + migration for `environment_templates` and `environments` in `apps/control-plane/src/infra/db/schema/environments.ts`; quote: template `key` unique, `image_digest` pinned, `image_status` enum `missing | building | ready | failed`; environment `name` 1–80 chars, unique per owner; `cpu_cores` numeric(4,2) within manifest bounds; `memory_mb` int within bounds; `resolution` jsonb `{width,height}` | null (desktop templates only); `*_ciphertext` + `key_version` for env-agent token, stream password, stream master token; `status` per environment state machine
- [X] T134 [US2] Create Drizzle schema + migration for `resource_leases` and `visual_captures` in `apps/control-plane/src/infra/db/schema/{leases.ts,captures.ts}`; quote: `holder_kind` enum `execution | user_control`; partial unique index on `resource_id WHERE released_at IS NULL`; `phase` enum `after_action | fallback_poll | manual`; `delete_after` = now + `retention_visual_days`; `execution_id` null for monitor fallback polling captures (not persisted beyond 5 min)

### Desktop image and env-agent (US2)

- [X] T135 [US2] Finalize the desktop image in `images/desktop-linux/` (Dockerfile FROM baseimage-selkies pinned by tag + digest; XFCE, Chromium launched on the Selkies display with remote debugging on `127.0.0.1:9222`, xdotool, env-agent started as a service; hardening env `HARDEN_DESKTOP=true`, `SELKIES_ENABLE_CLIPBOARD=false`, `SELKIES_FILE_TRANSFERS=none`, audio/webcam/microphone/gamepad disabled) applying the S3 sandbox decision (depends on T022)
- [X] T136 [US2] Implement env-agent core in `images/env-agent/src/{server.ts,auth.ts,health.ts}`: listens `0.0.0.0:7801`, bearer token on every request with constant-time compare, Zod-validated I/O, `GET /health` `{ ready, display, resolution, chromium }`
- [X] T137 [US2] Implement env-agent desktop endpoints in `images/env-agent/src/desktop.ts`: `POST /desktop/screenshot` (X11 capture → WebP, `scale` 0.25..1, `X-Width`/`X-Height`), `GET /desktop/cursor`, `POST /desktop/input` via xdotool (move/click/drag/scroll/key/type; bounded to screen; ≤ 50 actions/s; text ≤ 10,000 chars)
- [X] T138 [US2] Implement env-agent browser endpoints in `images/env-agent/src/browser.ts`: `WS /browser/cdp` bidirectional proxy to `127.0.0.1:9222`, `POST /browser/ensure`
- [X] T139 [US2] Add `pnpm images:build desktop-linux` wiring (build + digest capture written to the template manifest) in `images/desktop-linux/build.sh` and root `package.json`

### Environment runtime (US2)

- [X] T140 [US2] Implement the environment runtime HTTP server over Unix socket `$NEXUS_DATA/run/env-runtime.sock` (mode `0600`, bearer `envRuntimeToken` held by the control plane only) with routes `GET /capacity`, `GET|POST /templates/:key/image[/prepare]`, `POST /environments`, `POST …/start|stop|restart`, `DELETE`, `GET …/status|stats|logs`, `GET /events` (SSE) in `apps/environment-runtime/src/api/`
- [X] T141 [US2] Implement the Docker layer (dockerode) enforcing container invariants from `contracts/environment-runtime.md` (own bridge `nexus-env-<id>`, no published ports, no Docker socket, no host mounts, named volume for `/config` only, `CapDrop: ALL` + minimal adds, `no-new-privileges`, `PidsLimit`, `NanoCpus`, `Memory`, `MemorySwap = Memory`, `ShmSize ≥ 1 GB`, labels `nexus.environment=<id>`) with NO API surface to change them, in `apps/environment-runtime/src/docker/` and `apps/environment-runtime/src/networks/`
- [X] T142 [US2] Implement capacity accounting (`cpuCoresTotal/Reserved`, `memoryMb*`) returning `409 CAPACITY_INSUFFICIENT { requested, available }` and `424 TEMPLATE_UNAVAILABLE` in `apps/environment-runtime/src/capacity/`
- [X] T143 [US2] Implement template/image management (status `missing|building|ready|failed`, prepare with progress events) and Docker event translation (`died|oom|started|stopped|health_failed|image_progress`) in `apps/environment-runtime/src/{templates,events}/`; start waits for env-agent `/health` (timeout 90 s)

### Control plane — environments, resources, adapters, streaming (US2)

- [X] T144 [US2] Implement the environment-runtime client (Unix socket, token, typed errors) in `apps/control-plane/src/modules/environments/runtime.client.ts`
- [X] T145 [US2] Implement `environments` module for M1: template listing and `POST /environment-templates/:id/prepare`, `POST /environments` (generates env-agent token / stream password / master token, encrypts, capacity failure → environment `failed` with reason and NO resources, US5-AS5), `GET /environments[/:id]`, `POST …/start|stop` (stop without confirmation flow in M1 — superseded in US5), environment status sync from runtime events, in `apps/control-plane/src/modules/environments/`
- [X] T146 [US2] Implement resource registration on environment start per template manifest (`desktop`, `browser` for M1; `exclusive` true; capabilities from manifest) with `available` on `running` and `unavailable` when leaving `running` (grants retained), plus `GET /resources` and `GET /resources/:id` basic, in `apps/control-plane/src/modules/resources/`
- [X] T147 [US2] Implement the `leases` module (acquire exclusive leases before `queued → initializing`; waiting emits `execution.queued_waiting`/activity `waiting_for_resource`; wait limit from settings → `failed`; release on terminal states; retained through approval/pause) in `apps/control-plane/src/modules/leases/`
- [X] T148 [US2] Define the `ResourceAdapter` interface and `AuthorizedOperation`/`OperationResult` types (output ≤ 32 KB text to model with truncation marker, binary only as images, full output ≤ 10 MB to blob; all output untrusted) in `apps/control-plane/src/modules/adapters/adapter.ts`
- [X] T149 [US2] Implement the browser adapter (Playwright `connectOverCDP` through the env-agent proxy; tools `browser.navigate` http/https only, `browser.read_page`, `browser.screenshot`, `browser.click`, `browser.type`, `browser.select`, `browser.press`; `urlAllow`/`urlDeny` restrictions enforced on EVERY request and redirect hop via `context.route("**/*")` calling `checkUrlRestrictions` (not only on the agent-supplied URL; test redirect, `location=`, `window.open` and subresource bypasses); `health()`) in `apps/control-plane/src/modules/adapters/browser/`
- [X] T150 [P] [US2] Implement the desktop adapter (`desktop.screenshot`, `desktop.mouse`, `desktop.keyboard` via env-agent; emits `InputActivity`; `capture()`; `health()`) in `apps/control-plane/src/modules/adapters/desktop/`
- [X] T151 [US2] Extend the gateway: register adapters, resource-resolution with `resourceScope`, `held` status for resource-unavailable, after-action screenshot when `produces_visual` (write blob + `visual_captures` row, emit `visual.captured` and `input.activity`), `resource.acquired|released|in_use|unavailable` events, activity `waiting_for_resource` (extends T099) in `apps/control-plane/src/modules/gateway/gateway.service.ts`
- [X] T152 [US2] Implement visual capture REST: `GET /executions/:id/captures`, `GET /captures/:id/image` (`image/webp`), `GET /environments/:id/screenshot` (monitor fallback) in `apps/control-plane/src/modules/executions/captures.controller.ts` and `apps/control-plane/src/modules/environments/screenshot.controller.ts`
- [X] T153 [US2] Implement the stream session + proxy: `POST /environments/:id/stream/session` `{ mode: "view" | "control" }` → `{ streamPath, token, expiresAt, quality }` with `low|balanced|high` quality mapped to Selkies settings, `GET/WS /environments/:id/stream/**` reverse proxy requiring session cookie + stream token, encoder runs only while a viewer or execution uses the resource (FR-050), applying S2 result, in `apps/control-plane/src/modules/environments/stream-proxy/` (depends on T021)
- [X] T154 [US2] Implement user take-control: `POST /resources/:id/control` → `user_control` lease (`200 { leaseId }`), `DELETE /resources/:id/control`; agent operations become `held` and resume re-authorized on release; emit `resource.control_taken|control_returned` into affected executions; `control` stream mode only with an active lease, in `apps/control-plane/src/modules/resources/control.controller.ts`
- [X] T155 [US2] Implement realtime topics `environments` (status, utilization, template image progress) and `resources` (status changes) in `apps/control-plane/src/modules/realtime/topics/{environments.topic.ts,resources.topic.ts}`

### Frontend (US2)

- [X] T156 [P] [US2] Implement environments UI (list, create form with template, CPU, memory, resolution within manifest bounds, image-prepare progress, start/stop, status and failure reason) in `apps/web/src/features/environments/`
- [X] T157 [P] [US2] Implement the resource registry UI (list with type, origin, capabilities, status, agent count; basic detail) in `apps/web/src/features/resources/`
- [X] T158 [US2] Implement the Live Monitor core (`apps/web/src/features/monitor/`): layout with state/activity header, timeline pane, visual pane; live Selkies view embedded via stream session; "In use: <resource>" label from `resource.in_use`; click/typing overlay from `input.activity`; hide the visual pane entirely when the execution used no visual resources (US2-AS5)
- [X] T159 [US2] Implement timeline ↔ visual correlation in the monitor (select `tool.*` entry → show its `visual_capture`; select a capture → highlight its timeline entry; FR-047) in `apps/web/src/features/monitor/correlation.ts`
- [X] T160 [US2] Implement live-view fallback (screenshot polling from `/environments/:id/screenshot`, "Live view unavailable — showing screenshots" within 5 s, "Reconnecting…" state, backfill after reconnect), monitoring-quality selector, and stream start/stop on mount/unmount, in `apps/web/src/features/monitor/live-view.tsx`
- [X] T161 [US2] Implement take-control / hand-back controls in the monitor, shown only when authorized, with handover entries rendered in the timeline, in `apps/web/src/features/monitor/take-control.tsx`
- [X] T162 [US2] Add testkit helpers to seed environments/resources/grants directly in the DB so US2 can be validated independently of the US3 grants API in `packages/testkit/src/fixtures/{environments.ts,grants.ts}`

**Checkpoint**: US2 independently functional — V2 passes; SC-004/SC-005 checks green; isolation probes pass.

---

## Phase 5: User Story 3 — Control exactly what each agent can access (Priority: P1)

**Goal**: Per-agent, per-resource, per-capability grants with default deny re-evaluated on every operation; immediate revocation including running executions; denials shown in timeline and audited; agents cannot change permissions.

**Independent Test**: Quickstart V3 — read-only grant + write attempt rejected and audited; revoke mid-run → next call denied with `grant.revoked`; prompt-injected escalation impossible; resource and agent views list the relationships.

### Tests for User Story 3 (write first, expect FAIL) ⚠️

- [X] T163 [P] [US3] Unit tests for `authorize()` full matrix: no grant → deny; read-only vs write; unknown capability; restrictions (`urlAllow`, `urlDeny`, `paths`, `commands`); resource outside `resourceScope`; resource `unavailable` → hold; user-control lease → hold; revoked grant; policy → `require_approval` result shape, in `packages/domain/test/permissions/authorize.test.ts`
- [X] T164 [P] [US3] Security suite (SC-006 core subset, SC-007): permission matrix across every catalog tool; self-escalation attempts (calling nonexistent admin/permission tools, calling REST-like tool names); prompt-injection escalation via page content; revocation mid-run (zero successful uses after confirmation); each rejection produces a timeline `tool.denied` and an `operation.denied` audit record, and each authorized resource operation produces a redacted persisted `operation.allowed` audit record, in `tests/security/permission-matrix.test.ts`
- [X] T165 [P] [US3] Integration test for grants API (create/revoke audited; `PATCH` = revoke + new grant; unique active grant per (agent, resource); capabilities ⊆ resource capabilities; deleting a resource hard-deletes grants after auditing) in `apps/control-plane/test/integration/grants.test.ts`
- [X] T166 [P] [US3] Integration test for `GET /agents/:id/access` and `GET /resources/:id` listing agents + capabilities (US3-AS5/AS6) in `apps/control-plane/test/integration/access-views.test.ts`
- [X] T167 [P] [US3] E2E for V3 (grant, denied write, revoke mid-run, resource/agent access views) in `tests/e2e/us3-permissions.spec.ts`

### Implementation for User Story 3

- [X] T168 [P] [US3] Create grant contracts in `packages/contracts/src/rest/grants.ts`: `Grant`, `POST /grants` `{ agentId, targetKind, resourceId?, toolId?, capabilities[], restrictions? }`, `GrantRestrictions` (`urlAllow`, `urlDeny`, `paths`, `commands`)
- [X] T169 [US3] Implement `authorize()` (pure; inputs: current grants, policies, resource state, leases, scope; outputs `allow | deny(reason) | hold(reason) | require_approval(policy)`; default deny) in `packages/domain/src/permissions/authorize.ts`
- [X] T170 [US3] Implement the `permissions` module: `GET/POST /grants`, `PATCH /grants/:id` (revoke + new grant), `DELETE /grants/:id` (revoke) with `granted_by`/`revoked_by = user`, audit `grant.created|grant.revoked`, grants readable only by the user session (never the internal API), in `apps/control-plane/src/modules/permissions/`
- [X] T171 [US3] Replace the US1 global-tools-only `Authorizer` in the gateway with `domain/permissions.authorize` fed by current grants/policies/resource/lease state read per operation (grants never cached across calls); `deny` → `tool.denied` + audit `operation.denied` with reason, `allow` → redacted persisted audit `operation.allowed`, `hold` → `held` (extends T099) in `apps/control-plane/src/modules/gateway/gateway.service.ts`
- [X] T172 [US3] Implement revocation propagation: on grant revoke, emit `grant.revoked` into every running execution of that agent touching the grant, and publish on the `resources` topic; the next gateway call re-reads grants (SC-007), in `apps/control-plane/src/modules/permissions/revocation.service.ts`
- [X] T173 [US3] Extend `ClaimBundle` tool manifest + `validateSubmission` wiring so a tool is offered only if assigned AND (global, or a grant covers its capability on at least one in-scope resource, or an MCP tool grant exists) in `apps/control-plane/src/modules/internal-api/routes/claim.ts` and `apps/control-plane/src/modules/executions/executions.service.ts`
- [X] T174 [US3] Extend `GET /resources/:id` (`agents: [{agent, capabilities[], restrictions}]`) and `GET /agents/:id/access` (`resources: [{resource, grant, capabilities[], toolsUsable[]}]`, `warnings[]`) in `apps/control-plane/src/modules/{resources,agents}/`
- [X] T175 [US3] Implement the internal-API route allowlist test hook (fails build if any route under `/internal/v1` matches grants/policies/agents/credentials/environments/resources) in `apps/control-plane/src/modules/internal-api/allowlist.ts`
- [X] T176 [P] [US3] Implement permissions UI: grant/revoke dialog per agent × resource with capability checkboxes (read/write distinguished, sensitivity badges, restrictions inputs) in `apps/web/src/features/permissions/`
- [X] T177 [P] [US3] Implement resource detail page (agents with access + capabilities) and agent access view (tools, authorized resources, granted capabilities together; global vs resource tools distinguished, FR-039) in `apps/web/src/features/resources/resource-detail.tsx` and `apps/web/src/features/agents/access-view.tsx`
- [X] T178 [US3] Render `tool.denied` (reason) and `grant.revoked` timeline entries distinctly in `apps/web/src/features/monitor/timeline-entries/`

**Checkpoint**: US1 + US2 + US3 complete = M1. Core acceptance scenario passes end to end (V1–V3, with the real Anthropic credential once). SC-006 core subset and SC-007 security suite 100% green; host-path SC-006 completion is a M3 gate.

---

## Phase 6: User Story 4 — Approve or reject sensitive operations (Priority: P2, M2)

**Goal**: Configurable approval policies per resource/capability; requests pause the execution in `waiting_for_approval`, appear in the monitor and dashboard with masked parameters, survive restarts, and execute with exactly the approved parameters after re-authorization. Also delivers pause/resume (FR-017) because both use the same suspend/continue machinery.

**Independent Test**: Quickstart V4 — policy on `browser.interact`, run a clicking task, approve once and reject once, restart services with a pending request and confirm it is still pending and not executed.

### Tests for User Story 4 (write first, expect FAIL) ⚠️

- [X] T179 [P] [US4] Unit tests for the approval-request state machine (`pending → approved | rejected | expired | cancelled`; terminal states immutable) and approval-policy resolution (resource-specific → type-wide → catalog default) in `packages/domain/test/approvals/{state-machine,policy-resolution}.test.ts`
- [X] T180 [P] [US4] Security tests for approval bypass: operation never executes before `approved` (SC-010 100%); replayed/double decisions → `409 APPROVAL_ALREADY_DECIDED`; modified parameters cannot be approved (stored approved params only); approval of a request whose grant was revoked meanwhile is re-denied; expiry counts as rejection; in `tests/security/approval-bypass.test.ts`
- [X] T181 [P] [US4] Integration tests: approval flow end to end with scripted provider (suspend → `waiting_for_approval` → approve → executes → `continue` job → `running`; reject → agent receives `rejected by user`), restart persistence (pending survives all-service restart, not executed), expiry job, masked params, in `apps/control-plane/test/integration/approvals.test.ts`
- [X] T182 [P] [US4] Integration tests for pause/resume at a step boundary (`running → paused → running`, leases retained, `PAUSE_UNSUPPORTED` when mechanism lacks suspension, `409 INVALID_TRANSITION`) in `apps/control-plane/test/integration/pause-resume.test.ts`
- [X] T183 [P] [US4] E2E for V4 (approve, reject, dashboard-highlighted pending request, restart persistence) in `tests/e2e/us4-approvals.spec.ts`

### Implementation for User Story 4

- [X] T184 [P] [US4] Create approval contracts in `packages/contracts/src/rest/approvals.ts`: `ApprovalPolicy`, `ApprovalRequest` `{id, agent, resource, operation, paramsMasked, requestedAt, expiresAt, status}`, approve/reject bodies `{ note? }`
- [X] T185 [P] [US4] Implement the approval state machine and policy resolution in `packages/domain/src/approvals/{state-machine.ts,policy-resolution.ts}`
- [X] T186 [US4] Create Drizzle schema + migration for `approval_policies` and `approval_requests` in `apps/control-plane/src/infra/db/schema/approvals.ts`; quote: policy exactly one of `resource_type`/`resource_id` set; `expiry_s` int | null (null = never expires; expiry ⇒ rejected); `is_default` seeded defaults; request `status` enum `pending | approved | rejected | expired | cancelled`; `outcome` enum `executed_succeeded | executed_failed | not_executed` | null; `params_masked` jsonb with sensitive params masked
- [X] T187 [US4] Implement the `approvals` module: `GET /approvals?status=pending&executionId`, `GET /approvals/:id`, `POST …/approve`, `POST …/reject` (audited `approval.decided`; `409 APPROVAL_ALREADY_DECIDED`), and `approval-policies` CRUD (defaults changeable, delete resets to catalog default; defaults per T056: host write/command, fs delete) in `apps/control-plane/src/modules/approvals/`
- [X] T188 [US4] Extend the gateway for `require_approval`: create `approval_requests` with masked params (per `sensitive_params`), execution → `waiting_for_approval` (activity `waiting_for_approval`), `approval.requested` event (also on `approvals` topic), return `pending_approval` (extends T099) in `apps/control-plane/src/modules/gateway/approval-flow.ts`
- [X] T189 [US4] Implement approval continuation: on approve re-run authorize with current grants, execute with the stored approved parameters, record result, set execution `running`, enqueue `continue`; on reject/expire store tool result `{ error: "rejected by user" | "approval expired" }` and enqueue `continue`; leases held through `waiting_for_approval`, in `apps/control-plane/src/modules/approvals/continuation.service.ts`
- [X] T190 [US4] Implement the approval expiry sweeper (uses `approval_expiry_s` / policy `expiry_s`; expiry = rejection, never approval) and cancel-on-execution-cancel (`cancelled`) in `apps/control-plane/src/modules/approvals/expiry.job.ts`
- [X] T191 [US4] Implement `continue` job handling in the runtime: claim a `continue` job (transcript includes decided tool results), `finish { suspended }` on `pending_approval`/`paused`, in `apps/agent-runtime/src/step-loop/suspension.ts` and `apps/agent-runtime/src/worker/worker.ts`
- [X] T192 [US4] Implement pause/resume: `POST /executions/:id/pause` (step boundary → `paused`, `409 INVALID_TRANSITION`/`PAUSE_UNSUPPORTED`), `POST /executions/:id/resume` (enqueue `continue`), heartbeat `controls.pause` in `apps/control-plane/src/modules/executions/pause.service.ts` and `apps/agent-runtime/src/step-loop/step-loop.ts`
- [X] T193 [US4] Implement realtime `approvals` topic (created/decided deltas, snapshot of pending) in `apps/control-plane/src/modules/realtime/topics/approvals.topic.ts`
- [X] T194 [P] [US4] Implement approvals UI: approvals page (pending list with agent, resource, operation, masked params, approve/reject with note), approval policy settings per resource/capability with expiry, in `apps/web/src/features/approvals/`
- [X] T195 [US4] Surface approvals and pause/resume in the Live Monitor (pending approval panel with 2 s visibility target, `waiting_for_approval` state, pause/resume buttons enabled only when supported with explanation otherwise, FR-049) in `apps/web/src/features/monitor/{approval-panel.tsx,controls.tsx}`

**Checkpoint**: US4 independently functional — V4 passes; SC-010 100%.

---

## Phase 7: User Story 5 — Manage environment lifecycle independently of agents (Priority: P2, M2)

**Goal**: Full environment lifecycle (create/start/stop/restart/delete), utilization and logs, confirmation when in use, correct resource side effects, agents untouched; environment filesystem and terminal resources; manual resource registration.

**Independent Test**: Quickstart V5 — stop idle env (resources `unavailable`, grants kept), stop in-use env with confirmation (executions get `resource.unavailable`), delete (agents-losing-access list; agents remain), over-capacity create → `failed` with reason and no resources.

### Tests for User Story 5 (write first, expect FAIL) ⚠️

- [X] T196 [P] [US5] Integration tests for confirmation flow (`409 CONFIRMATION_REQUIRED` with affected executions + `confirmToken` valid 2 min and bound to action/target) for stop/restart/delete in `apps/control-plane/test/integration/env-confirmation.test.ts`
- [X] T197 [P] [US5] Integration test for SC-014: stopping/deleting environments leaves 100% of agents and non-environment configuration intact; delete removes resources + grants and returns `agentsLosingAccess[]` in `apps/control-plane/test/integration/env-lifecycle-agents-intact.test.ts`
- [X] T198 [P] [US5] Integration tests for in-flight failure: env stops/crashes mid-execution → resource `unavailable`, `resource.unavailable` event, in-flight op fails, execution fails or continues explicitly (never silent), in `apps/control-plane/test/integration/env-crash-midrun.test.ts`
- [X] T199 [P] [US5] Security tests for env-agent filesystem confinement to `/config/workspace` (traversal, symlink, absolute paths) and terminal restrictions in `tests/security/env-fs-terminal.test.ts`
- [X] T200 [P] [US5] E2E for V5 (stop/start/delete flows, in-use confirmation dialog, failed creation reason) in `tests/e2e/us5-env-lifecycle.spec.ts`

### Implementation for User Story 5

- [X] T201 [US5] Implement confirm-token service (2 min validity; bound to same action and target) and apply to `POST /environments/:id/stop|restart` and `DELETE /environments/:id` returning `affected` executions in `apps/control-plane/src/modules/environments/confirm.service.ts`
- [X] T202 [US5] Implement `restart`, `PATCH /environments/:id` (name, CPU, memory, resolution applied on next start; bounds validated), and `DELETE /environments/:id` (`202 { agentsLosingAccess[] }`; removes container/network/volume, resources, and grants; audited `environment.deleted`) in `apps/control-plane/src/modules/environments/lifecycle.service.ts`
- [X] T203 [US5] Implement environment `GET /environments/:id` detail (status, reason, params, resources[], utilization, activeExecutions[]), `GET /environments/:id/stats`, `GET /environments/:id/logs?tail=500` (redacted), and periodic utilization publishing on the `environments` topic in `apps/control-plane/src/modules/environments/{stats.controller.ts,logs.controller.ts}`
- [X] T204 [US5] Implement mid-execution resource loss handling: on runtime events `died|oom|health_failed` or stop, mark resources `unavailable`, release leases, emit `resource.unavailable` into affected executions, fail in-flight tool invocations with a clear error, and mark environment `failed`, in `apps/control-plane/src/modules/environments/event-sync.service.ts`
- [X] T205 [US5] Implement env-agent filesystem endpoints (`/fs/list|read|write|delete`, confined to `/config/workspace`, `O_NOFOLLOW`) and `/terminal/exec` (`{ command, args[], cwd, timeoutS }` → `{ exitCode, stdout, stderr, truncated }`) in `images/env-agent/src/{fs.ts,terminal.ts}`
- [X] T206 [P] [US5] Implement env `filesystem` and `terminal` adapters and tools (`fs.list`, `fs.read`, `fs.write`, `fs.delete`, `terminal.exec`; `fs.delete` default approval) and register these resources from the template manifest on start, in `apps/control-plane/src/modules/adapters/{env-fs,env-terminal}/`
- [X] T207 [P] [US5] Implement manual resource registration and edit: `POST /resources` (supported manual types only), `PATCH /resources/:id`, `DELETE /resources/:id?confirmToken` (manual/host only; returns `agentsLosingAccess[]`) in `apps/control-plane/src/modules/resources/manual.controller.ts`
- [X] T208 [P] [US5] Implement full environments UI: restart, edit parameters, delete, confirmation dialog listing affected executions, utilization gauges, log viewer, exposed resources, failure reason, in `apps/web/src/features/environments/{detail.tsx,confirm-dialog.tsx,logs.tsx}`
- [X] T209 [P] [US5] Implement manual-resource form and resource status filters in `apps/web/src/features/resources/{manual-form.tsx,filters.tsx}`

**Checkpoint**: US5 independently functional — V5 passes; SC-014 100%.

---

## Phase 8: User Story 6 — Inspect execution history and diagnose failures (Priority: P2, M2)

**Goal**: Filterable history, full execution detail (steps, tool calls, approvals, retries, usage/cost, captures), crash recovery (`interrupted` / `outcome unknown`), model capture inspection with redaction, retention and deletion, audit view.

**Independent Test**: Quickstart V6 — completed/failed/cancelled runs filtered by agent/status/date; `kill -9` mid-run then restart shows `interrupted` with events intact and nothing re-executed; model call inspection without secrets; retention run and deletion remove history and blobs but keep audit records.

### Tests for User Story 6 (write first, expect FAIL) ⚠️

- [X] T210 [P] [US6] Integration tests for restart recovery (SC-009): `kill -9` of control plane + runtime mid-run → state `interrupted`, prior events intact, in-flight tool `outcome_unknown`, unsafe-to-retry operations never re-executed, 100% of prior executions/events inspectable, in `apps/control-plane/test/integration/recovery.test.ts`
- [X] T211 [P] [US6] Integration tests for history filtering (agent, status, date range; cursor pagination) and detail endpoints (steps, tool invocations, full bounded output, model capture `404` when disabled/expired) in `apps/control-plane/test/integration/history.test.ts`
- [X] T212 [P] [US6] Integration tests for retention (visual/model-capture/execution `delete_after`; blob file deleted before row; orphan sweeper) and `DELETE /executions/:id` (`409` if non-terminal; audit records kept) in `apps/control-plane/test/integration/retention.test.ts`
- [X] T213 [P] [US6] Secret-leak canary scan (SC-011) over DB dump, blobs, logs, REST/WS responses, model captures, and exports in `tests/security/secret-canary.test.ts` (runs via `pnpm test:secrets`)
- [X] T214 [P] [US6] E2E for V6 (filters, failed-run diagnosis without raw logs, restart recovery view, capture inspection, deletion) in `tests/e2e/us6-history.spec.ts`

### Implementation for User Story 6

- [X] T215 [US6] Implement the lease sweeper and restart recovery: expired `runner_lease_expires_at` or platform start → `running|initializing → interrupted`; tool invocations in `executing` → `outcome_unknown` (`tool.outcome_unknown { safeToRetry }`); idempotency prevents re-execution; BullMQ `maxStalledCount: 0` retained, in `apps/control-plane/src/modules/executions/recovery.service.ts`
- [X] T216 [US6] Implement history queries: filters `agentId, state, from, to, limit, cursor` on `GET /executions` with durations, plus `GET /executions/:id/tool-invocations/:invId/output` (full bounded redacted output via blob) in `apps/control-plane/src/modules/executions/history.controller.ts`
- [X] T217 [US6] Implement model capture storage and `GET /executions/:id/steps/:stepId/model-capture` (`{ request, response, usage, estCostUsd }`, control plane re-redacts runtime capture, drops it when `model_capture_enabled=false`, `404` if disabled/expired) in `apps/control-plane/src/modules/executions/model-capture.service.ts`
- [X] T218 [US6] Implement the retention job (`retention_execution_days`, `retention_visual_days`, `retention_model_capture_days`; deletes blob file first, then row), wire root command `pnpm nexus retention:run`, and add its quickstart validation in `apps/control-plane/src/modules/executions/retention.job.ts`, `apps/control-plane/src/cli/retention.ts`, and root `package.json`
- [X] T219 [US6] Implement `DELETE /executions/:id` (events, steps, captures, blobs removed; audit records kept; `409` if non-terminal) in `apps/control-plane/src/modules/executions/delete.service.ts`
- [X] T220 [P] [US6] Implement `GET /audit-records?action&from&to&limit&cursor` in `apps/control-plane/src/modules/audit/audit.controller.ts`
- [X] T221 [P] [US6] Implement history UI: list with filters (agent, status, date range), status badges distinguishing completed/failed/cancelled/interrupted, execution detail with steps, tool calls (duration + result + truncation flag), approvals, errors/retries, usage + estimated cost, captures gallery, "outcome unknown" markers, in `apps/web/src/features/history/`
- [X] T222 [P] [US6] Implement model-call inspector (request/response/tokens/cost, redacted) and delete-execution action in `apps/web/src/features/history/{model-call.tsx,delete-dialog.tsx}`
- [X] T223 [P] [US6] Implement audit view (filters by action/date) in `apps/web/src/features/audit/`
- [X] T224 [P] [US6] Implement settings UI for retention, monitoring quality, resource wait limit, approval expiry, and model capture toggle in `apps/web/src/features/settings/preferences.tsx`

**Checkpoint**: US6 independently functional — V6 passes; SC-009 and the SC-011 core subset checks green. Host-bridge and MCP secret coverage remain M3 completion gates.

---

## Phase 9: User Story 7 — Understand platform state at a glance from the dashboard (Priority: P2, M2)

**Goal**: Live dashboard of agents, executions, environments, resources, pending approvals, events, and metrics with one-step quick actions and explanatory empty states.

**Independent Test**: Quickstart V7 — fresh install shows empty states; with data, summaries are accurate and update without refresh; pending approval and active monitor reachable in one interaction.

### Tests for User Story 7 (write first, expect FAIL) ⚠️

- [X] T225 [P] [US7] Integration test for `GET /dashboard` aggregates (agents by status, active/recent executions, last-24h count, success rate, environments, resources by status, pending approvals, recent events) in `apps/control-plane/test/integration/dashboard.test.ts`
- [X] T226 [P] [US7] E2E for V7 (empty states on fresh install; live updates; one-click to pending approval and active monitor — SC-013; keyboard-only pass; 1366–2560 px widths; axe) in `tests/e2e/us7-dashboard.spec.ts`
- [X] T227 [P] [US7] Performance check: management screens respond ≤ 1 s with 3 executions + 2 environments running (SC-012) in `tests/perf/ui-responsiveness.test.ts`

### Implementation for User Story 7

- [X] T228 [P] [US7] Create dashboard contract in `packages/contracts/src/rest/dashboard.ts` per `contracts/rest-api.md` `GET /dashboard` shape
- [X] T229 [US7] Implement the `dashboard` module (`GET /dashboard`; metric deltas published on the `dashboard` topic when executions/approvals/environments change) in `apps/control-plane/src/modules/dashboard/` and `apps/control-plane/src/modules/realtime/topics/dashboard.topic.ts`
- [X] T230 [US7] Implement the dashboard UI: agents, active/recent executions, environments, resources, pending approvals (highlighted, opens in one step), recent events, metrics tiles (executions 24 h, success rate, active executions, running environments), live updates through `dashboard`/`executions`/`approvals`/`environments` topics, in `apps/web/src/features/dashboard/`
- [X] T231 [P] [US7] Implement dashboard quick actions (create agent, run task, open Live Monitor of an active execution, review approvals) and explanatory empty states for every section in `apps/web/src/features/dashboard/{quick-actions.tsx,empty-states.tsx}`

**Checkpoint**: US7 independently functional — V7 passes; SC-012/SC-013 checks green. **M2 complete.**

---

## Phase 10: User Story 8 — Controlled access to the user's own machine (Priority: P3, M3)

**Goal**: Nothing on the host exposed until explicitly enabled; scoped host folders (ro/rw) and a restricted terminal via a separate host bridge; confinement against traversal and links; approval required for write/command by default; immediate revocation.

**Independent Test**: Quickstart V8 — fresh install lists no host resources; read-only folder: read OK, write denied, `../` and symlink escapes rejected and audited; terminal allows only listed commands and requires approval; disabling revokes mid-run.

### Tests for User Story 8 (write first, expect FAIL) ⚠️

- [X] T232 [P] [US8] Unit tests for path confinement (normalize; reject absolute paths and NUL bytes; join with root; realpath of parent for creates; `== root || startsWith(root + sep)`; `O_NOFOLLOW`; `/proc/self/fd` re-check; symlink and `..` escapes) in `packages/domain/test/paths/confine.test.ts`
- [X] T233 [P] [US8] Security tests: traversal/symlink/hardlink escapes → `HOST_PATH_OUTSIDE_ROOT` / `HOST_SYMLINK_ESCAPE`; read-only folder write denied; disallowed command/cwd → `HOST_COMMAND_NOT_ALLOWED` / `HOST_CWD_NOT_ALLOWED`; bridge re-validates scope when the control plane is bypassed; every rejection audited (SC-006); in `tests/security/host-access.test.ts`
- [X] T234 [P] [US8] Integration tests for the host bridge API (list/read/write/delete/exec; `HOST_TIMEOUT`; `HOST_CAPABILITY_DISABLED` after revoke) in `apps/host-bridge/test/integration/bridge.test.ts`
- [X] T235 [P] [US8] E2E for V8 (enable folder, grant, read ok, write denied, escape rejected, terminal approval, revoke mid-run) in `tests/e2e/us8-host-access.spec.ts`

### Implementation for User Story 8

- [X] T236 [P] [US8] Create host contracts in `packages/contracts/src/rest/host.ts` and `packages/contracts/src/internal/host-bridge.ts` (`POST /host/folders`, `POST /host/terminal`, bridge API schemas, error codes)
- [X] T237 [US8] Implement path confinement in `packages/domain/src/paths/confine.ts` per the algorithm in `contracts/resource-adapters.md`
- [X] T238 [US8] Scaffold `apps/host-bridge/` (Unix socket `$NEXUS_DATA/run/host-bridge.sock` mode `0600`, bearer token held by control plane; loads enabled capabilities from the control plane at start and on change; re-validates scope on every call) in `apps/host-bridge/src/{main.ts,api/}`
- [X] T239 [P] [US8] Implement bridge filesystem operations (list/read/write/delete using the confinement algorithm, operating on the opened fd) in `apps/host-bridge/src/fs/` and `apps/host-bridge/src/confinement/`
- [X] T240 [P] [US8] Implement bridge terminal exec (allowed commands with `argsPattern`, allowed cwds, timeout, output cap, no shell interpretation) in `apps/host-bridge/src/terminal/`
- [X] T241 [US8] Implement the `host` module: `GET /host` (empty on fresh install), `POST /host/folders` (path must exist, canonicalized, `mode: ro|rw`; audited `host_capability.enabled`), `POST /host/terminal` (seeds approval policy `requires_approval=true`), `DELETE /host/:resourceId` (immediate revocation, `agentsLosingAccess[]`) in `apps/control-plane/src/modules/host/`
- [X] T242 [US8] Implement `host_filesystem` and `host_terminal` adapters (`host_fs.read|write|delete`, `host_terminal.exec`; calls the bridge only after gateway authorization; `GrantRestrictions.paths|commands` as subsets of the resource allowlist) in `apps/control-plane/src/modules/adapters/{host-fs,host-terminal}/`
- [X] T243 [US8] Seed host default approval policies (`host_fs.write`, `host_fs.delete`, `host_terminal.exec` require approval) and add host health to `/health` (`hostBridge?`) in `apps/control-plane/src/infra/db/seeds/index.ts` and `apps/control-plane/src/modules/health/`
- [X] T244 [P] [US8] Implement host-access UI (nothing listed by default; enable folder with ro/rw, enable restricted terminal with allowed commands/cwds/timeout, inspect, revoke) in `apps/web/src/features/host-access/`

**Checkpoint**: US8 independently functional — V8 passes; security suite extended to host.

---

## Phase 11: User Story 9 — Connect external tools through MCP integrations (Priority: P3, M3)

**Goal**: Register MCP servers, discover tools (ungranted by default), enable/disable tools, grant per agent, treat results as untrusted, fail fast when unreachable, revoke integration.

**Independent Test**: Quickstart V9 — register the testkit MCP server, tools listed "not granted"; grant one tool to agent A only (agent B denied); stop server → `disconnected` and calls fail fast; malformed output → `MCP_INVALID_OUTPUT` and execution continues.

### Tests for User Story 9 (write first, expect FAIL) ⚠️

- [X] T245 [P] [US9] Implement the testkit MCP server (loopback; tools incl. one returning malformed/oversized output; `pnpm testkit:mcp`) in `packages/testkit/src/mcp-server.ts`
- [X] T246 [P] [US9] Integration tests for the MCP adapter (discovery upserts tools ungranted; per-agent tool grants; timeout 60 s; unreachable → resource `disconnected` and `INTEGRATION_UNREACHABLE` fast; `structuredContent` validated against `outputSchema`; invalid → `failed MCP_INVALID_OUTPUT`) in `apps/control-plane/test/integration/mcp.test.ts`
- [X] T247 [P] [US9] Security tests: discovered tools unusable until granted (FR-058); agent B cannot use agent A's tool grant; server-provided descriptions never grant anything; tool output treated as untrusted data; revoking the integration removes resource, tools, and grants with audit, in `tests/security/mcp-untrusted.test.ts`
- [X] T248 [P] [US9] E2E for V9 in `tests/e2e/us9-mcp.spec.ts`

### Implementation for User Story 9

- [X] T249 [P] [US9] Create integration contracts in `packages/contracts/src/rest/integrations.ts` (`Integration`, `IntegrationDetail { status, tools: [{tool, enabled, grantedAgents[]}] }`)
- [X] T250 [US9] Create Drizzle schema + migration for `integrations` in `apps/control-plane/src/infra/db/schema/integrations.ts`; quote: `kind` enum `mcp_streamable_http`; `name` unique per owner; `url` https, or http on loopback only; `auth_ciphertext, key_version` bytea | null; `status` enum `connected | disconnected | unauthorized | error`
- [X] T251 [US9] Implement the `integrations` module: `GET/POST /integrations`, `GET /integrations/:id`, `POST …/refresh`, `PATCH …/tools/:toolId { enabled }`, `DELETE /integrations/:id` (removes its `mcp_server` resource, tools, grants; audited; `agentsLosingAccess[]`); registering creates one resource (`type = mcp_server`, `origin_kind = integration`) and one `tools` row per discovered tool (`kind = mcp`, `enabled = true`, no grants), in `apps/control-plane/src/modules/integrations/`
- [X] T252 [US9] Implement the MCP adapter with `@modelcontextprotocol/sdk` Streamable HTTP (per-integration session; `tools/list` discovery; `tools/call` only after gateway authorization with an active tool grant; map `content` text/image, summarize others; validate `structuredContent`; status mirrored to the resource) in `apps/control-plane/src/modules/adapters/mcp/`
- [X] T253 [US9] Extend `authorize()` and the gateway for `target_kind = tool` grants and per-tool approval policy on `mcp.invoke` in `packages/domain/src/permissions/authorize.ts` and `apps/control-plane/src/modules/gateway/gateway.service.ts`
- [X] T254 [P] [US9] Implement integrations UI (register server, status, tool list with enable/disable and per-agent grant, inspect invocation input/result, revoke) in `apps/web/src/features/integrations/`

**Checkpoint**: US9 independently functional — V9 passes. **M3 complete.**

---

## Phase 12: Polish & Cross-Cutting Concerns

**Purpose**: Hardening, accessibility, documentation, and the final validation passes across all stories.

- [X] T255 [P] Run and fix the full axe + keyboard-only pass across all views at 1366–2560 px; verify `prefers-reduced-motion`, contrast (FR-063), and loading/empty/error/success states on every view (FR-062) in `tests/e2e/a11y-all-views.spec.ts`
- [X] T256 [P] Extend `pnpm test:secrets` canary coverage to environment secrets (env-agent token, stream password/master token), provider keys, MCP auth, and exports (SC-011); mark platform-managed environment coverage as the M2 subset and host-bridge/MCP coverage as the M3 completion gate, in `tests/security/secret-canary.test.ts`
- [X] T257 [P] Add CSRF/Origin/rebinding and unauthenticated-WS cases for every route group added in M2/M3 in `tests/security/csrf-origin.test.ts`
- [X] T258 [P] Documentation: update `README.md` (overview, prerequisites, setup per quickstart §1–§2), `docs/architecture.md` (process topology, trust boundaries), and `docs/operations.md` (data directory, backups, retention, reset)
- [X] T259 [P] Add OTLP export option (OpenTelemetry traces with `trace_id` on events; documented Langfuse destination per ADR-0004) in `packages/telemetry/src/otlp.ts` and `docs/operations.md`
- [X] T260 Re-verify the dependency register (license + maintenance status for every package added; Mastra `ee/` unused) and update `specs/001-nexus-agent-os/research.md` dependency table and `docs/frontend-integrations.md` as needed
- [X] T261 Threat-model review against ADR-0001: confirm no agent-reachable path changes permissions/policies/config, Docker socket confined to environment runtime, no env published ports, `Host`/`Origin` enforcement; record sign-off in `docs/adr/0001-process-topology.md`
- [X] T262 Run all quickstart validation scenarios V1–V9 with the scripted provider, then V1–V3 once with a real Anthropic credential; record results in `specs/001-nexus-agent-os/quickstart.md` "Validation log" section _(V1–V9 with the scripted provider done and logged 2026-11-18; the real-Anthropic-credential run of V1–V3 is waived by the project owner: NEXUS is used with local models for now. Revisit if a hosted provider is adopted)_
- [X] T263 Run individual moderated usability sessions with exactly 10 first-time users on the SC-001–SC-003 reference environment; record per-user elapsed time, timeline-to-visual/resource answers, activity-state answers at every checkpoint, 9/10 pass decisions, and findings in `docs/usability-sessions.md` _(waived by the project owner 2026-11-18: NEXUS has a single user, so a 10-person study is not possible; SC-001–SC-003 are unmeasured. Run the study if the project gains users)_
- [X] T264 Final CI gate: `pnpm typecheck && pnpm lint && pnpm depcruise && pnpm test && pnpm test:integration && pnpm test:contracts && pnpm test:security && pnpm test:secrets && pnpm test:e2e && pnpm test:perf` all green in `.github/workflows/ci.yml`

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies. Spikes S2–S4 depend on the prototype image (T020); ADR-0002 depends on S1; ADR-0006 depends on S2–S4.
- **Foundational (Phase 2)**: depends on Setup (T001–T011 at minimum; spikes need not be finished except where later tasks cite them). BLOCKS all user stories.
- **US1 (Phase 3)**: depends on Foundational. T106 (Mastra adapter) depends on S1; T107 is the fallback.
- **US2 (Phase 4)**: depends on Foundational and on US1's gateway, executions, and `resources`/`permission_grants` schemas (T086–T088, T099). Grants are seeded by testkit fixtures (T162) so US2 does not need the US3 API. T135/T153 depend on S3/S2.
- **US3 (Phase 5)**: depends on Foundational and US1 gateway (T099) and resources schema (T088); can run in parallel with US2 (different files) — the gateway edits (T151 vs T171) touch the same file and MUST be sequenced.
- **US4 (Phase 6)**: depends on US1 (gateway, continue/suspend) and US3 (`authorize()` returns `require_approval`).
- **US5 (Phase 7)**: depends on US2 (environments, resources).
- **US6 (Phase 8)**: depends on US1 (events/steps) and benefits from US2/US4 for richer detail; recovery depends on US1 lease/heartbeat.
- **US7 (Phase 9)**: depends on US1, US2, US4 data (reads existing entities).
- **US8 (Phase 10)**: depends on US3 (grants), US4 (approvals), and US5's resource deletion flow (T207).
- **US9 (Phase 11)**: depends on US3 (grants) and US4 (policies).
- **Polish (Phase 12)**: depends on all desired stories.

### Within Each Story

- Tests first (must fail), then contracts → domain → schema/migrations → services/adapters → endpoints → UI.
- Gateway file edits (T099 → T151 → T171 → T188 → T253) are strictly sequential; do not parallelize them.

### Parallel Opportunities

- Phase 1: T002–T007, T011–T017, and spikes T018/T021/T022/T023 after T020.
- Phase 2: all `[P]` test tasks (T025–T029), contract tasks (T030–T036), T043–T046, T057–T058, T060–T062.
- Phase 3: all test tasks T065–T074; contracts T075–T078; domain T079–T083; frontend T112/T113; adapters T107–T109.
- After US1: US2 and US3 can proceed in parallel by different developers; US4/US5/US6/US7 can be split after M1.

---

## Parallel Example: User Story 1

```bash
# Launch all US1 tests together (they must fail first):
Task: "Unit tests for the execution state machine in packages/domain/test/executions/state-machine.test.ts"
Task: "Unit tests for validateSubmission in packages/domain/test/executions/validate-submission.test.ts"
Task: "Integration test for the Tool Gateway idempotency in apps/control-plane/test/integration/gateway-global-tools.test.ts"

# Launch US1 contracts and domain logic together:
Task: "Create provider contracts in packages/contracts/src/rest/providers.ts"
Task: "Create agent contracts in packages/contracts/src/rest/agents.ts"
Task: "Implement the execution state machine in packages/domain/src/executions/state-machine.ts"
Task: "Implement agent status derivation in packages/domain/src/agents/status.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1 only)

1. Phase 1 Setup (incl. spike S1) → Phase 2 Foundational.
2. Phase 3 US1 (T065–T115).
3. **STOP and VALIDATE**: V1 with the scripted provider, then once with a real Anthropic credential; SC-003/SC-008.

### Incremental Delivery (milestones from plan.md)

1. **M0**: Phases 1–2 → empty authenticated UI, spikes resolved.
2. **M1**: US1 → US2 + US3 (parallelizable) → V1–V3 pass; SC-004/005/007/008 and the SC-006 core subset green. This is the brief's core acceptance scenario.
3. **M2**: US4 → US5 → US6 → US7 (+ memory T116–T119) → V4–V7 pass; SC-009/010/012/013/014 and the SC-011 core subset green; complete the 10-user SC-001–003 study.
4. **M3**: US8 → US9 → V8–V9 pass; complete host-path SC-006 and host/MCP-secret SC-011, then close full security gates.
5. Polish: Phase 12.

### Parallel Team Strategy

1. Team completes Setup + Foundational together.
2. After US1: Developer A → US2 (environment runtime, env-agent, monitor), Developer B → US3 (permissions, security suite), Developer C → US4 prep (approval domain + contracts).
3. Stories integrate through the gateway; keep gateway edits serialized.

---

## Notes

- `[P]` = different files, no dependency on incomplete tasks.
- `[USn]` maps each task to its story for traceability; Setup, Foundational, and Polish tasks carry no story label.
- Cross-cutting traceability: T001–T064 support M0, constitution Principles I–X, FR-007/011/012/013/014/019/027/035/037/038/051/054/056/062/063, and the shared contract/security gates; T255–T264 support FR-054/056/062/063, SC-001–SC-014, and final constitution/dependency/operations gates.
- Each story is independently completable and testable using testkit fixtures (T057–T058, T162) where it would otherwise need another story's UI.
- Verify tests fail before implementing; commit after each task or logical group.
- Avoid: vague tasks, same-file conflicts across parallel tasks, cross-story coupling that breaks independence.
