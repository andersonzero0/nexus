# Contract: Public REST API (Frontend ↔ Control Plane)

**Base**: `http://127.0.0.1:<port>/api` (loopback only) · **Format**: JSON · **Schemas**: zod in
`packages/contracts/src/rest/*`, OpenAPI 3.1 generated from them at `/api/openapi.json`.

## Cross-cutting rules

- **Auth**: session cookie `nexus_session` (HttpOnly, SameSite=Strict). Every endpoint except
  `GET /health`, `GET /auth/state`, `POST /auth/setup` (only while no user exists), and `POST /auth/login`
  requires a session → `401 UNAUTHENTICATED`.
- **CSRF / rebinding**: mutating requests MUST send `X-Nexus-CSRF: 1`; `Host` and `Origin` MUST match the
  configured loopback origins → `403 FORBIDDEN_ORIGIN`.
- **Validation**: request bodies/queries parsed by zod; failure → `400 VALIDATION_FAILED` with field issues.
- **Errors**: RFC 9457 `application/problem+json`:
  `{ type, title, status, code, detail, issues?, context? }` — `code` is a stable machine string.
- **Pagination**: cursor-based: `?limit=50&cursor=<opaque>` → `{ items, nextCursor }`.
- **Concurrency**: editable entities return `version`; `PATCH` requires `ifVersion` → `409 VERSION_CONFLICT`.
- **Confirmation flow** (FR-026, edge cases): destructive actions affecting running work return
  `409 CONFIRMATION_REQUIRED` with `context: { affected: {...}, confirmToken }`; repeat with
  `?confirmToken=<token>` (valid 2 min, bound to the same action and target).
- **Secrets** are write-only: never present in any response (FR-007).
- **Async**: submissions return `202 Accepted` with the created resource id immediately (FR-015).

## Stable error codes (non-exhaustive)

`UNAUTHENTICATED`, `FORBIDDEN_ORIGIN`, `VALIDATION_FAILED`, `NOT_FOUND`, `VERSION_CONFLICT`,
`CONFIRMATION_REQUIRED`, `INVALID_TRANSITION`, `AGENT_DISABLED`, `AGENT_MISCONFIGURED`,
`PROVIDER_CREDENTIAL_MISSING`, `PROVIDER_CREDENTIAL_INVALID`, `MODEL_UNAVAILABLE`,
`PERMISSION_MISSING` (context lists tool → missing capability), `AGENT_HAS_ACTIVE_EXECUTIONS`,
`ENVIRONMENT_CAPACITY_INSUFFICIENT`, `TEMPLATE_UNAVAILABLE`, `RESOURCE_UNAVAILABLE`,
`PAUSE_UNSUPPORTED`, `APPROVAL_ALREADY_DECIDED`, `HOST_PATH_OUTSIDE_ROOT`, `INTEGRATION_UNREACHABLE`.

---

## Auth & settings (M1)

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/health` | — | `{ status, version, components: {db, redis, envRuntime, hostBridge?} }` |
| GET | `/auth/state` | — | `{ setupRequired: bool, authenticated: bool }` |
| POST | `/auth/setup` | `{ passphrase }` (≥ 12 chars) | `204`, sets cookie; `409` if already set up |
| POST | `/auth/login` | `{ passphrase }` | `204`, sets cookie; `401`; rate-limited |
| POST | `/auth/logout` | — | `204` |
| GET | `/settings` | — | `UserSettings` (data-model) |
| PATCH | `/settings` | partial `UserSettings` | `UserSettings` |

## Providers & models (M1) — FR-007..FR-011

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/providers` | — | `ProviderCredential[]` (`{id, kind, label, baseUrl, secretHint, status, statusReason, sendsDataExternally, lastVerifiedAt}`) |
| POST | `/providers` | `{ kind, label, baseUrl?, secret? }` | `201 ProviderCredential` (verification runs immediately; status reflects result) |
| PATCH | `/providers/:id` | `{ label?, baseUrl?, secret? }` | `ProviderCredential` |
| DELETE | `/providers/:id` | — | `200 { affectedAgents[] }` — agents that used it are now `misconfigured` (edge case: revoked credentials) |
| POST | `/providers/:id/verify` | — | `ProviderCredential` |
| GET | `/providers/:id/models` | `?refresh=true` | `ModelCatalogEntry[]` |
| PATCH | `/providers/:id/models/:modelId/pricing` | `{ inputPerMTok, outputPerMTok, cacheReadPerMTok? }` | `ModelCatalogEntry` |

## Tools (M1)

| Method | Path | Response |
|---|---|---|
| GET | `/tools` | `Tool[]` with `kind: global \| resource \| mcp`, `resourceType`, `capability {key, access, sensitivity}` (FR-039) |

## Agents (M1) — FR-001..FR-006

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/agents` | `?status=` | `AgentSummary[]` |
| POST | `/agents` | `AgentCreate { name, description, instructions, providerCredentialId, modelId, modelSettings, memoryMode, limits, toolKeys[] }` | `201 Agent` |
| GET | `/agents/:id` | — | `Agent` (incl. `status`, `statusReasons`, `version`) |
| PATCH | `/agents/:id` | partial `AgentCreate` + `ifVersion` | `Agent` |
| POST | `/agents/:id/enable` | — | `Agent` |
| POST | `/agents/:id/disable` | `{ runningExecutions: "cancel" \| "let_finish" }` | `Agent` |
| DELETE | `/agents/:id` | `?deleteHistory=bool` | `204`; `409 AGENT_HAS_ACTIVE_EXECUTIONS` |
| GET | `/agents/:id/access` | — | `AgentAccess { tools[], resources: [{resource, grant, capabilities[], toolsUsable[]}], warnings[] }` (FR-006, US3-AS6) |
| GET | `/agents/:id/memory` | — | `MemoryItem[]` (M2) |
| DELETE | `/agents/:id/memory` | — | `204` clear all (M2) |
| DELETE | `/agents/:id/memory/:itemId` | — | `204` (M2) |

## Executions (M1; pause/resume, history filters, deletion M2) — FR-012..FR-021, FR-052..FR-055

| Method | Path | Body / Query | Response |
|---|---|---|---|
| POST | `/agents/:id/executions` | `{ task, resourceScope?: uuid[] }` | `202 { executionId, state: "queued" }`; `422` with `AGENT_DISABLED \| AGENT_MISCONFIGURED \| PROVIDER_CREDENTIAL_MISSING \| MODEL_UNAVAILABLE \| PERMISSION_MISSING` (FR-012, US1-AS5) |
| GET | `/executions` | `?agentId&state&from&to&limit&cursor` | `ExecutionSummary[]` (`{id, agent:{id,name}, task, state, activity, startedAt, endedAt, durationMs, estCostUsd}`) |
| GET | `/executions/:id` | — | `ExecutionDetail` (summary + result, error, limits, usage, resourceScope, pendingApprovals, activeResourceId, lastSeq) |
| GET | `/executions/:id/events` | `?afterSeq&limit` | `ExecutionEvent[]` ordered by `seq` (backfill; same schema as WS) |
| GET | `/executions/:id/steps` | — | `ExecutionStep[]` |
| GET | `/executions/:id/tool-invocations` | — | `ToolInvocation[]` (params masked, results truncated with flag) |
| GET | `/executions/:id/tool-invocations/:invId/output` | — | full bounded output (redacted) |
| GET | `/executions/:id/steps/:stepId/model-capture` | — | `{ request, response, usage, estCostUsd }` redacted; `404` if capture disabled/expired (FR-054) |
| GET | `/executions/:id/captures` | — | `VisualCapture[]` (`{id, resourceId, toolInvocationId, eventSeq, capturedAt, width, height}`) |
| GET | `/captures/:id/image` | — | `image/webp` |
| POST | `/executions/:id/cancel` | — | `202 { state }`; idempotent for terminal states (FR-016) |
| POST | `/executions/:id/pause` | — | `202`; `409 INVALID_TRANSITION` |
| POST | `/executions/:id/resume` | — | `202` |
| DELETE | `/executions/:id` | — | `204` deletes events, steps, captures, blobs (audit records kept); `409` if non-terminal |

## Environments (M1 create/start/stream; full lifecycle M2) — FR-022..FR-027

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/environment-templates` | — | `EnvironmentTemplate[]` (`{id, key, name, imageStatus, manifest}`) |
| POST | `/environment-templates/:id/prepare` | — | `202` builds/pulls image; progress via WS `environments` |
| GET | `/environments` | — | `EnvironmentSummary[]` |
| POST | `/environments` | `{ name, templateId, cpuCores, memoryMb, resolution?, startNow?: bool }` | `202 Environment` (`creating`); capacity failure → env `failed` with reason (US5-AS5) |
| GET | `/environments/:id` | — | `EnvironmentDetail` (status, reason, params, resources[], utilization?, activeExecutions[]) |
| PATCH | `/environments/:id` | `{ name?, cpuCores?, memoryMb?, resolution? }` (applied on next start) | `Environment` |
| POST | `/environments/:id/start` | — | `202` |
| POST | `/environments/:id/stop` | `?confirmToken` | `202`; `409 CONFIRMATION_REQUIRED` listing affected executions |
| POST | `/environments/:id/restart` | `?confirmToken` | `202` |
| DELETE | `/environments/:id` | `?confirmToken` | `202 { agentsLosingAccess[] }`; confirmation as above (US5-AS4) |
| GET | `/environments/:id/stats` | — | `{ cpuPercent, memoryBytes, memoryLimitBytes, at }` |
| GET | `/environments/:id/logs` | `?tail=500` | `{ lines[] }` redacted |
| POST | `/environments/:id/stream/session` | `{ mode: "view" \| "control" }` | `{ streamPath, token, expiresAt, quality }`; `control` requires an authorized take-control (FR-049) |
| GET/WS | `/environments/:id/stream/**` | — | reverse proxy to the container's Selkies endpoint (session cookie + stream token) |
| GET | `/environments/:id/screenshot` | — | `image/webp` (monitor fallback, FR-046) |

## Resources & control (M1) — FR-028..FR-033

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/resources` | `?type&originKind&status` | `ResourceSummary[]` (with `agentCount`) |
| GET | `/resources/:id` | — | `ResourceDetail { ..., capabilities[], agents: [{agent, capabilities[], restrictions}] }` (US3-AS5) |
| POST | `/resources` | `ManualResourceCreate` (supported manual types only) | `201 Resource` (FR-030) |
| PATCH | `/resources/:id` | `{ name?, config? }` | `Resource` |
| DELETE | `/resources/:id` | `?confirmToken` | `200 { agentsLosingAccess[] }` (manual/host resources only) |
| POST | `/resources/:id/control` | — | `200 { leaseId }`; agent ops on it become `held` |
| DELETE | `/resources/:id/control` | — | `204` |

## Permissions (M1) — FR-034..FR-039

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/grants` | `?agentId&resourceId&toolId&active=true` | `Grant[]` |
| POST | `/grants` | `{ agentId, targetKind, resourceId?, toolId?, capabilities[], restrictions? }` | `201 Grant` (audited) |
| PATCH | `/grants/:id` | `{ capabilities?, restrictions? }` | `Grant` (implemented as revoke + new grant; returns new grant) |
| DELETE | `/grants/:id` | — | `204` revoke; effective for the next operation in running executions (FR-036) |

## Approvals (M2) — FR-040..FR-043

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/approval-policies` | — | `ApprovalPolicy[]` |
| POST | `/approval-policies` | `{ resourceType?, resourceId?, capabilityKey, requiresApproval, expiryS? }` | `201` |
| PATCH / DELETE | `/approval-policies/:id` | — | — (defaults can be changed but not deleted; delete resets to catalog default) |
| GET | `/approvals` | `?status=pending&executionId` | `ApprovalRequest[]` (`{id, agent, resource, operation, paramsMasked, requestedAt, expiresAt, status}`) |
| GET | `/approvals/:id` | — | `ApprovalRequest` |
| POST | `/approvals/:id/approve` | `{ note? }` | `ApprovalRequest`; `409 APPROVAL_ALREADY_DECIDED` |
| POST | `/approvals/:id/reject` | `{ note? }` | `ApprovalRequest` |

## Dashboard, audit (M2)

| Method | Path | Response |
|---|---|---|
| GET | `/dashboard` | `{ agents:{total,enabled,misconfigured}, executions:{active[], recent[], last24h, successRate24h}, environments:{running, total, items[]}, resources:{byStatus}, pendingApprovals[], recentEvents[] }` (FR-060) |
| GET | `/audit-records` | `?action&from&to&limit&cursor` → `AuditRecord[]` (FR-056) |

## Host access (M3) — FR-031..FR-033, Story 8

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/host` | — | `{ bridgeStatus, capabilities: HostResource[] }` (empty on fresh install) |
| POST | `/host/folders` | `{ name, path, mode: "ro" \| "rw" }` | `201 Resource` (`host_filesystem`); path must exist, is canonicalized; audited |
| POST | `/host/terminal` | `{ name, allowedCommands: [{path, argsPattern?}], allowedCwds[], timeoutS }` | `201 Resource` (`host_terminal`); approval policy seeded `requires_approval=true` |
| DELETE | `/host/:resourceId` | — | `200 { agentsLosingAccess[] }`; immediate revocation (US8-AS4) |

## Integrations (M3) — FR-057..FR-059, Story 9

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/integrations` | — | `Integration[]` |
| POST | `/integrations` | `{ name, kind: "mcp_streamable_http", url, authSecret? }` | `201 Integration` + discovered tools (all ungranted) |
| GET | `/integrations/:id` | — | `IntegrationDetail { status, tools: [{tool, enabled, grantedAgents[]}] }` |
| POST | `/integrations/:id/refresh` | — | re-discover tools |
| PATCH | `/integrations/:id/tools/:toolId` | `{ enabled }` | `Tool` |
| DELETE | `/integrations/:id` | — | `200 { agentsLosingAccess[] }` |
