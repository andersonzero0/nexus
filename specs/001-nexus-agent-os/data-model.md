# Phase 1 Data Model: NEXUS Agent Operating System — Core Platform

**Feature**: `001-nexus-agent-os` | **Date**: 2026-11-16 | **Plan**: [plan.md](./plan.md) | **Research**: [research.md](./research.md)

Authoritative store: PostgreSQL 18, schema `nexus` (research R5). Large payloads (screenshots, model
captures, oversized tool output) live in the `BlobStore` and are referenced by `blob_id` (R13).
Field types are logical; the Drizzle schema in `apps/control-plane/src/infra/db/schema/` is the source
of truth once implemented, and every JSON column has a zod schema in `packages/contracts`.

## Conventions

- `id`: UUIDv7, primary key. All timestamps are `timestamptz` (UTC).
- `owner_id` on every owned record → `local_users.id` (single local user today; multi-user later).
- Soft deletion (`deleted_at`) only where history must keep a reference (agents, resources); other
  deletions are hard deletes with cascades listed per entity.
- Secrets are stored only as `*_ciphertext` (AES-256-GCM) + `key_version`; never returned by the API.
- "Redacted" = passed through the redactor (R12) before persistence.
- Milestone tags: **M1** = Stories 1–3, **M2** = Stories 4–7, **M3** = Stories 8–9.

## Entity relationship overview

```text
local_users 1─* sessions
local_users 1─* (every owned entity)

provider_credentials 1─* model_catalog_entries
provider_credentials 1─* agents (via model selection)

agents 1─* agent_tool_assignments *─1 tools
agents 1─* agent_memory_items
agents 1─* permission_grants *─1 resources | tools
agents 1─* executions

environment_templates 1─* environments 1─* resources (origin = environment)
integrations (MCP) 1─* resources (origin = integration) 1─* tools (kind = mcp)
resources 1─* resource_leases
resources 1─* approval_policies (or policy by resource_type)

executions 1─* execution_events
executions 1─* execution_steps 1─* tool_invocations
executions 1─* transcript_entries
executions 1─* approval_requests 1─1 tool_invocations
executions 1─* visual_captures *─1 blobs
audit_records (append-only, references by id only, no FK cascades)
```

---

## Identity and settings

### `local_users` (M1)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| passphrase_hash | text | argon2id; set at first-run setup |
| created_at, updated_at | timestamptz | |

Exactly one row in the first release. Setup endpoint is only callable while zero rows exist.

### `sessions` (M1)
| Field | Type | Rules |
|---|---|---|
| id | uuid | stored hashed (`token_hash`), cookie carries the raw token |
| owner_id | uuid → local_users | |
| token_hash | text | SHA-256 of the session token |
| created_at, last_seen_at, expires_at | timestamptz | idle timeout 12 h, absolute 7 d (configurable) |

### `user_settings` (M1, extended in M2)
| Field | Type | Rules |
|---|---|---|
| owner_id | uuid (PK) | |
| monitoring_quality | enum `low \| balanced \| high` | default `balanced` (FR-050) |
| resource_wait_limit_s | int \| null | default 600; null = wait indefinitely |
| approval_expiry_s | int \| null | default null (no expiry; spec assumption) |
| retention_execution_days | int \| null | default null = keep until deleted (FR-055) |
| retention_visual_days | int | default 30 |
| retention_model_capture_days | int | default 30 |
| model_capture_enabled | bool | default true (FR-054) |

---

## AI providers and models

### `provider_credentials` (M1)
| Field | Type | Rules |
|---|---|---|
| id, owner_id | uuid | |
| kind | enum `anthropic \| openai_compatible` | extensible (FR-009) |
| label | text | 1–80 chars, unique per owner |
| base_url | text \| null | required for `openai_compatible`; https or loopback http only |
| secret_ciphertext, key_version | bytea, int | null allowed for keyless local endpoints |
| secret_hint | text | last 4 chars only (FR-007) |
| sends_data_externally | bool | derived: `anthropic` → true; `openai_compatible` → false only if base URL is loopback (FR-011) |
| status | enum `unverified \| valid \| invalid` | set by verify (FR-010) |
| status_reason | text \| null | provider error, redacted |
| last_verified_at | timestamptz \| null | |
| created_at, updated_at | timestamptz | |

Changing or deleting a credential writes an audit record; agents referencing it are re-evaluated
(→ `misconfigured` when invalid or deleted).

### `model_catalog_entries` (M1)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| provider_credential_id | uuid → provider_credentials | cascade delete |
| model_id | text | e.g., `claude-opus-5-5`; unique per credential |
| display_name | text | |
| available | bool | from last models-endpoint refresh |
| context_window, max_output_tokens | int \| null | |
| price_input_per_mtok, price_output_per_mtok, price_cache_read_per_mtok | numeric(10,4) \| null | seeded from bundled price list; user-editable |
| price_source | enum `published \| user \| none` | |
| refreshed_at | timestamptz | |

---

## Agents

### `agents` (M1)
| Field | Type | Rules |
|---|---|---|
| id, owner_id | uuid | stable identity (FR-002) |
| name | text | 1–80 chars, unique per owner among non-deleted |
| description | text | ≤ 2,000 chars |
| instructions | text | ≤ 100,000 chars |
| enabled | bool | default true |
| status | enum `enabled \| disabled \| misconfigured` | derived and stored: `disabled` if `!enabled`; else `misconfigured` if credential missing/invalid or model unavailable; else `enabled` |
| status_reasons | jsonb (string[]) | e.g., `["provider credential invalid"]` |
| provider_credential_id | uuid → provider_credentials \| null | set null on credential delete |
| model_id | text \| null | must exist and be `available` in catalog for that credential |
| model_settings | jsonb | `{ effort: low\|medium\|high\|xhigh\|max, maxOutputTokens, thinkingDisplay: omitted\|summarized, refusalFallback: bool }` (provider-specific keys validated per kind) |
| memory_mode | enum `none \| persistent` | FR-004 |
| limit_max_steps | int | 1–500, default 50 |
| limit_max_duration_s | int | 10–86,400, default 1,800 |
| limit_max_spend_usd | numeric(10,4) \| null | null = no spend limit |
| version | int | optimistic concurrency on edit |
| created_at, updated_at, deleted_at | timestamptz | |

Rules: not bound to any environment (FR-003) — there is **no** environment FK. Deleting an agent with
non-terminal executions is rejected (`AGENT_HAS_ACTIVE_EXECUTIONS`); history keeps the agent snapshot.
Disabling blocks new submissions; running executions are handled per user's choice (cancel / let finish).

### `tools` (M1 catalog; M3 adds MCP rows)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| key | text | unique, e.g., `browser.navigate`, `clock.now`, `mcp.<integrationId>.<name>` |
| name, description | text | description shown to the model |
| kind | enum `global \| resource \| mcp` | FR-039 |
| resource_type | enum (see resources) \| null | required for `resource` and `mcp` |
| capability_key | text \| null | required for `resource`/`mcp`; one capability per tool |
| integration_id | uuid → integrations \| null | for `mcp` |
| input_schema | jsonb | JSON Schema; validated before dispatch |
| output_schema | jsonb \| null | MCP `outputSchema` when present |
| sensitive_params | jsonb (string[]) | JSON pointers masked in approvals/timeline |
| safe_to_retry | bool | used by restart recovery (FR-020) |
| produces_visual | bool | triggers after-action capture (R15) |
| enabled | bool | MCP tools can be disabled (FR-057) |

Built-in rows are seeded from the catalog in `contracts/resource-adapters.md`.

### `agent_tool_assignments` (M1)
| Field | Type | Rules |
|---|---|---|
| agent_id | uuid → agents | cascade |
| tool_id | uuid → tools | cascade |
| PK (agent_id, tool_id) | | |

A tool is offered to the model only if assigned **and** (global, or a grant covers its capability on at
least one in-scope resource, or an MCP tool grant exists).

### `agent_memory_items` (M2; FR-004)
| Field | Type | Rules |
|---|---|---|
| id, agent_id | uuid | cascade on agent hard delete |
| content | text | ≤ 4,000 chars, redacted |
| source_execution_id | uuid \| null | |
| created_at | timestamptz | |

Only exists for `memory_mode = persistent`. User can list and clear (one or all). Written only via the
`memory.save` global tool (passes through the gateway like any tool).

---

## Environments and resources

### `environment_templates` (M1)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| key | text | unique, e.g., `linux-desktop` |
| name, description | text | |
| image_ref, image_digest | text | digest pinned; build/pull status tracked |
| manifest | jsonb | `TemplateManifest` (contracts/environment-runtime.md): exposed resources + capabilities, parameter bounds, defaults |
| image_status | enum `missing \| building \| ready \| failed` | |

### `environments` (M1, full lifecycle M2)
| Field | Type | Rules |
|---|---|---|
| id, owner_id | uuid | |
| name | text | 1–80 chars, unique per owner |
| template_id | uuid → environment_templates | |
| cpu_cores | numeric(4,2) | within manifest bounds (e.g., 1–8) |
| memory_mb | int | within bounds (e.g., 2,048–16,384) |
| resolution | jsonb `{width,height}` \| null | desktop templates only (e.g., 1280×720 … 2560×1440) |
| status | enum, see state machine | |
| status_reason | text \| null | e.g., "insufficient memory: requested 8 GB, 3.1 GB available" |
| container_id, network_id | text \| null | set by environment runtime |
| env_agent_token_ciphertext, stream_password_ciphertext, stream_master_token_ciphertext, key_version | bytea | generated at create |
| last_started_at, created_at, updated_at | timestamptz | |

**Environment state machine**

```text
creating ──ok──▶ running            creating ──error──▶ failed
creating ──created, startNow=false──▶ stopped
running ──stop──▶ stopping ──▶ stopped
stopped ──start──▶ starting ──ok──▶ running      starting ──error──▶ failed
running ──restart──▶ restarting ──▶ running | failed
running ──container died/oom──▶ failed
failed ──start──▶ starting
{stopped, failed, running*} ──delete──▶ deleting ──▶ (row removed)
```
`*` stop/delete while an execution uses its resources requires confirmation (FR-026): the API returns
`409 CONFIRMATION_REQUIRED` with affected executions until called with the returned `confirmToken`.

Resource side effects (FR-025): entering `running` → its resources `available` (registered on first
start); leaving `running` → resources `unavailable` (grants retained); `failed` during creation → no
resources registered (US5-AS5); delete → resources and their grants removed, response lists agents that
lost access; agents untouched (SC-014).

### `resources` (M1)
| Field | Type | Rules |
|---|---|---|
| id, owner_id | uuid | |
| type | enum `desktop \| browser \| terminal \| filesystem \| host_filesystem \| host_terminal \| mcp_server` | extensible (Principle IV) |
| origin_kind | enum `environment \| host \| integration \| manual` | FR-028, FR-030 |
| origin_id | uuid \| null | environment / integration id |
| name | text | e.g., "Research Desktop · Browser" |
| status | enum `available \| unavailable \| disconnected \| unauthorized` | FR-028 |
| exclusive | bool | desktop/browser true (spec assumption) |
| capabilities | jsonb (string[]) | subset of the type's catalog |
| config | jsonb | type-specific, validated: e.g., host folder `{root, mode: ro\|rw}`; host terminal `{allowedCommands[], allowedCwds[], timeoutS}` |
| created_at, updated_at, deleted_at | timestamptz | |

Status rules: `unauthorized` = credentials for an integration/host bridge rejected; `disconnected` =
integration or bridge unreachable. Host resources exist only after explicit enablement (FR-031).

### `resource_leases` (M1)
| Field | Type | Rules |
|---|---|---|
| id, resource_id | uuid | |
| holder_kind | enum `execution \| user_control` | |
| execution_id | uuid \| null | |
| acquired_at, released_at | timestamptz | partial unique index on `resource_id WHERE released_at IS NULL` |

`user_control` lease = user took control in the Live Monitor; agent operations on that resource are
`held` until released (spec edge case). Handover events are written to the affected execution.

---

## Permissions and approvals

### Capability catalog (static, `packages/contracts`)
`{ key, resourceType, access: read|write, sensitivity: low|medium|high, defaultRequiresApproval }` — see
`contracts/resource-adapters.md`.

### `permission_grants` (M1)
| Field | Type | Rules |
|---|---|---|
| id, owner_id | uuid | |
| agent_id | uuid → agents | |
| target_kind | enum `resource \| tool` | `tool` for MCP tool grants (FR-057/058) |
| resource_id | uuid → resources \| null | required when `resource` |
| tool_id | uuid → tools \| null | required when `tool` |
| capabilities | jsonb (string[]) | non-empty, ⊆ resource capabilities |
| restrictions | jsonb | optional narrowing, e.g., `{paths:["docs/"]}`, `{urlAllow:["*.example.com"]}` |
| granted_at, revoked_at | timestamptz | active = `revoked_at IS NULL` |
| granted_by, revoked_by | enum `user` | only the user (FR-037); stored for audit clarity |

Unique active grant per (agent, resource) or (agent, tool). Editing capabilities = revoke + new grant
(full audit trail). Deleting a resource hard-deletes its grants after auditing them.

### `approval_policies` (M2)
| Field | Type | Rules |
|---|---|---|
| id, owner_id | uuid | |
| resource_type | enum \| null | type-wide policy |
| resource_id | uuid \| null | resource-specific policy overrides type-wide |
| capability_key | text | |
| requires_approval | bool | |
| expiry_s | int \| null | null = never expires; expiry ⇒ rejected (FR-043) |
| is_default | bool | seeded defaults (host write/command, fs delete) |

Exactly one of `resource_type`/`resource_id` set. Resolution: resource-specific → type-wide →
capability catalog default.

### `approval_requests` (M2)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| execution_id, agent_id, resource_id, tool_invocation_id | uuid | |
| capability_key, operation | text | operation = tool key |
| params_masked | jsonb | sensitive params masked (FR-042) |
| policy_id | uuid | |
| status | enum `pending \| approved \| rejected \| expired \| cancelled` | |
| requested_at, expires_at, decided_at | timestamptz | |
| decision_note | text \| null | |
| outcome | enum `executed_succeeded \| executed_failed \| not_executed` \| null | FR-043 |

**State machine**: `pending → approved | rejected | expired | cancelled` (cancelled when the execution is
cancelled). Terminal states are immutable. Survives restarts (US4-AS4) — no runner holds it.

---

## Executions

### `executions` (M1)
| Field | Type | Rules |
|---|---|---|
| id, owner_id | uuid | FR-013 |
| agent_id | uuid → agents | kept after agent soft delete |
| agent_snapshot | jsonb | name, model, provider kind, instructions hash, tool keys, limits — identity snapshot for history |
| task | text | 1–20,000 chars, redacted |
| state | enum, see state machine | FR-014 |
| state_reason | text \| null | e.g., `waiting_for_resource: Research Desktop`, `limit_reached: max_steps` |
| activity | enum `idle \| thinking \| requesting_tool \| executing \| waiting_for_approval \| waiting_for_resource \| held_by_user \| finished` | FR-018 / SC-003 display |
| resource_scope | jsonb (uuid[]) | resources this execution may use (default: all resources the agent holds grants on; user may narrow at submit) |
| limits | jsonb | snapshot of agent limits at submit |
| result | text \| null | final answer, redacted |
| error | jsonb \| null | `{code, message, stepId?, toolInvocationId?, provider?}` |
| last_seq | bigint | event sequence counter |
| step_count | int | |
| usage | jsonb | `{inputTokens, outputTokens, cacheReadTokens, estCostUsd}` totals |
| runner_id | text \| null | runtime worker id |
| runner_lease_expires_at | timestamptz \| null | R4 liveness |
| cancel_requested_at, pause_requested_at | timestamptz \| null | |
| transcript_version | int | append-only checkpoint version |
| created_at (= queued), started_at, ended_at | timestamptz | duration = ended_at − started_at |
| delete_after | timestamptz \| null | retention |

**Execution state machine** (only these transitions; every transition writes an
`execution.state_changed` event with actor and reason):

```text
queued ──leases acquired, claimed──▶ initializing ──▶ running
queued ──cancel──▶ cancelled
queued ──wait limit exceeded | validation failed at dispatch──▶ failed
initializing ──▶ running | failed | cancelled | interrupted
running ──approval required──▶ waiting_for_approval
running ──pause (step boundary)──▶ paused
running ──final answer──▶ completed
running ──error | retries exhausted | limit reached──▶ failed
running ──cancel──▶ cancelled
running ──runner lost | platform restart──▶ interrupted
waiting_for_approval ──decided (approve/reject/expire)──▶ running
waiting_for_approval ──cancel──▶ cancelled
paused ──resume──▶ running
paused ──cancel──▶ cancelled
```
Terminal: `completed`, `failed`, `cancelled`, `interrupted`. Leases on exclusive resources are held
through `waiting_for_approval` and `paused` and released on any terminal state.

### `execution_events` (M1)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| execution_id | uuid → executions | cascade on execution delete |
| seq | bigint | unique per execution, gap-free |
| type | text | one of the event types in `contracts/websocket-protocol.md` |
| at | timestamptz | |
| actor | enum `user \| platform \| runtime \| agent` | |
| payload | jsonb | zod-validated per type, redacted |
| step_id, tool_invocation_id, resource_id, visual_capture_id, approval_request_id | uuid \| null | correlation keys (FR-047) |
| trace_id | text \| null | OpenTelemetry correlation |

Insert-only (no updates). Written in the same transaction as the state change it describes.

### `transcript_entries` (M1)
| Field | Type | Rules |
|---|---|---|
| execution_id | uuid | cascade |
| version | int | PK with execution_id; append-only, must equal `transcript_version + 1` |
| role | enum `system \| user \| assistant \| tool` | provider-neutral |
| content | jsonb | provider-neutral blocks (text, tool_call, tool_result, thinking-opaque) — opaque provider blocks kept unmodified for replay |
| created_at | timestamptz | |

The durable checkpoint used by `continue` jobs (R2). Not shown raw in the UI.

### `execution_steps` (M1)
| Field | Type | Rules |
|---|---|---|
| id, execution_id | uuid | |
| index | int | 0-based, unique per execution |
| status | enum `running \| completed \| failed \| cancelled` | |
| model_id, provider_kind | text | model actually used (may differ when refusal fallback triggers) |
| stop_reason | text \| null | `end_turn`, `tool_use`, `max_tokens`, `refusal`, … |
| usage | jsonb | `{inputTokens, outputTokens, cacheReadTokens}` |
| est_cost_usd | numeric(12,6) \| null | |
| retries | int | |
| capture_blob_id | uuid → blobs \| null | redacted request/response when capture enabled (FR-054) |
| started_at, ended_at | timestamptz | |

### `tool_invocations` (M1)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| execution_id, step_id | uuid | |
| tool_call_id | text | model-assigned id |
| idempotency_key | text | unique; `executionId:toolCallId` |
| tool_id, tool_key | uuid, text | |
| resource_id, capability_key | uuid \| null, text \| null | null for global tools |
| params | jsonb | redacted; masked fields per `sensitive_params` |
| params_blob_id | uuid \| null | when params exceed 64 KB |
| decision | enum `allowed \| denied \| approval_required \| held` | |
| decision_reason | text \| null | e.g., `no grant for browser.download on Research Desktop · Browser` |
| grant_id, policy_id, approval_request_id | uuid \| null | |
| status | enum, see below | |
| result_summary | jsonb \| null | truncated for display (≤ 32 KB) with `truncated: bool` |
| result_blob_id | uuid \| null | full output (bounded, 10 MB cap) |
| error | jsonb \| null | `{code, message}` |
| safe_to_retry | bool | copied from tool |
| requested_at, started_at, ended_at | timestamptz | duration = ended − started |

**Tool invocation state machine**

```text
requested ──deny──▶ denied
requested ──approval required──▶ awaiting_approval ──approved──▶ executing
                                                  ──rejected/expired──▶ rejected
requested ──held (user control)──▶ held ──released──▶ requested (re-authorized)
requested ──allow──▶ executing ──▶ succeeded | failed
executing ──platform restart──▶ outcome_unknown
{requested, held, awaiting_approval} ──execution cancelled──▶ cancelled
```
Only `succeeded` is shown as success (FR-018).

### `visual_captures` (M1)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| execution_id | uuid \| null | null for monitor fallback polling captures (not persisted beyond 5 min) |
| resource_id | uuid | |
| tool_invocation_id, event_id | uuid \| null | correlation (FR-047) |
| phase | enum `after_action \| fallback_poll \| manual` | |
| blob_id | uuid → blobs | |
| width, height | int | |
| captured_at | timestamptz | |
| delete_after | timestamptz | now + `retention_visual_days` |

### `blobs` (M1)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| kind | enum `visual_capture \| model_capture \| tool_output \| tool_params` | |
| storage_key | text | relative path in BlobStore |
| content_type | text | |
| size_bytes | bigint | |
| sha256 | text | integrity |
| created_at, delete_after | timestamptz | |

Retention job deletes the blob file first, then the row; orphan sweeper reconciles.

---

## Integrations (M3)

### `integrations`
| Field | Type | Rules |
|---|---|---|
| id, owner_id | uuid | |
| kind | enum `mcp_streamable_http` | stdio later (sandboxed) |
| name | text | unique per owner |
| url | text | https, or http on loopback only |
| auth_ciphertext, key_version | bytea \| null | bearer/header secret |
| status | enum `connected \| disconnected \| unauthorized \| error` | mirrored to its `mcp_server` resource |
| last_discovered_at, last_seen_at | timestamptz | |

Registering an integration creates one `resources` row (`type = mcp_server`, `origin_kind = integration`)
and one `tools` row per discovered tool (`kind = mcp`, `enabled = true`, **no grants**). Revoking
(deleting) the integration removes its resource, tools, and grants, with audit records.

---

## Audit

### `audit_records` (M1)
| Field | Type | Rules |
|---|---|---|
| id | uuid | |
| at | timestamptz | |
| actor_kind | enum `user \| agent \| platform` | |
| actor_id | uuid \| null | user id or agent id |
| action | text | e.g., `grant.created`, `grant.revoked`, `approval.decided`, `operation.denied`, `credential.updated`, `host_capability.enabled`, `environment.deleted` |
| target_kind, target_id | text, uuid \| null | |
| execution_id | uuid \| null | no FK (survives execution deletion) |
| outcome | enum `success \| denied \| failed` | |
| details | jsonb | redacted |

Append-only: DB role has no `UPDATE`/`DELETE`; trigger rejects them (R5). Not subject to execution
retention; exported/listed via `GET /api/audit-records`.

---

## Validation rules mapped to requirements

| Rule | Enforced where | Requirement |
|---|---|---|
| Submission rejected unless agent `enabled`, credential `valid`, model `available`, and every assigned resource tool has a covering grant | `ExecutionsService.submit` → `domain/executions/validateSubmission` | FR-012, US1-AS5 |
| Default deny; current grants read per operation | Tool Gateway → `domain/permissions/authorize` | FR-035, FR-036 |
| No agent-reachable path mutates grants/policies/agent/credentials | Internal API route allowlist + tool catalog | FR-037 |
| Only listed state transitions | `domain/executions/stateMachine` (throws `INVALID_TRANSITION`) | FR-014 |
| Approval-required operations never execute before `approved` | Gateway + `approval_requests` FSM | FR-041, SC-010 |
| Host paths confined to root (realpath + `O_NOFOLLOW` + fd re-check) | `domain/paths/confine` + host bridge | FR-032 |
| Secrets only as ciphertext; redaction on every persisted/displayed string | `crypto`, `redaction` | FR-007, FR-054, SC-011 |
| Environment create refused when capacity insufficient | Environment runtime capacity check | Edge case |
| Exclusive resource single holder | Partial unique index on `resource_leases` | Edge case |
