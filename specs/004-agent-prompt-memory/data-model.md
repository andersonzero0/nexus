# Data Model: Agent Base Prompt, Resource Awareness, Learning Memory and Lean Context (feature 004)

**Spec**: [spec.md](./spec.md) · **Research**: [research.md](./research.md) · **Migration**: `apps/control-plane/drizzle/0010_004_prompt_memory.sql`
(Drizzle schema: new `apps/control-plane/src/infra/db/schema/prompt.ts` and `quality.ts`; additive columns in `identity.ts`,
`agents.ts`, `resources.ts`, `integrations.ts`, `memory.ts`, `executions.ts`; shared enums in `packages/contracts`.)

Conventions from features 001–003 apply: UUIDv7 ids, `timestamptz`, schema `nexus`, DB check constraints that mirror the zod
enums, text redacted before insert where it can carry secrets, persisted JSON validated by zod on read and write (Principle V).
Every change in this migration is **additive**, and every new column has a default that reproduces today's behaviour, except the
base prompt, which is intentionally on (Default) for every agent.

## Overview

```text
base_prompt_versions (platform, seeded from code) ◄── agent_prompt_settings.custom_based_on_version
                                                  ◄── run_prompts.base_version
local_users 1 ─── 1 user_settings (+ profile_*)
agents 1 ─── 0..1 agent_prompt_settings                  (no row = all defaults)
agents 1 ─── * agent_memory_items (+ type/status/ref/origin/usage)
agents 1 ─── * agent_quality_daily                       (no FK to executions: survives retention)
resources (+ usage_note)    integrations (+ server_instructions, derived_description, use_server_description)
executions 1 ─── 0..1 run_prompts                         (assembled prompt, offered tools, counters)
executions 1 ─── * owner_labels
executions 1 ─── * tool_invocations (+ output_ref)
conversations 1 ─── 0..1 conversation_prompt_frames       (stable selections across turns)
agents 1 ─── * prompt_tests                               (ephemeral dry runs; never executions)
tools (+ platform_aid; new rows memory.update, memory.remove, tools.find, output.read, resources.list)
```

---

## New table `base_prompt_versions`

Platform content, seeded at boot from `BASE_PROMPT_VERSIONS` (`packages/domain/src/prompt/base-versions.ts`). Immutable.

| Column | Type | Rules |
|---|---|---|
| `version` | integer PK | ≥ 1; the current default = `max(version)` |
| `core_text` | text | rules 1–N; English; numbered imperative |
| `memory_rules_text` | text | appended only for `memory_mode = persistent` (FR-011) |
| `sha256` | text | sha256(core ‖ "\n\n" ‖ memory rules); boot refuses to start on mismatch with the code |
| `published_at` | timestamptz | from the registry |

Rules: `estimateTokens(core + "\n" + memory_rules) ≤ 600` for every version (unit test, SC-007). Rows are never updated or
deleted. An update trigger raises, using the 001 immutability function.

## `user_settings`: added columns (owner profile, FR-013)

| Column | Type | Rules |
|---|---|---|
| `profile_address_as` | text null | 1–80 chars, redacted |
| `profile_language` | text null | 1–40 chars (free text, e.g. "Portuguese (Brazil)") |
| `profile_timezone` | text null | valid IANA name (`Intl.DateTimeFormat` accepts it); null → host timezone |
| `profile_units` | text null | `metric` \| `imperial` |

## New table `agent_prompt_settings` (FR-014–FR-018, FR-039, FR-043, FR-048, FR-053)

One row per agent, created on the first change. **Absent row = every default below.**

| Column | Type | Default | Rules |
|---|---|---|---|
| `agent_id` | uuid PK → agents ON DELETE CASCADE | | |
| `base_mode` | text | `default` | `default` \| `custom` \| `off` |
| `custom_text` | text null | | 1–8,000 chars after trim; required iff `base_mode = custom` (check) |
| `custom_based_on_version` | int null → base_prompt_versions | | required iff `custom_text` is set |
| `notice_dismissed_version` | int null → base_prompt_versions | | the notice shows when `current > based_on` and `current ≠ dismissed` |
| `reminders_enabled` | boolean | true | FR-048 |
| `lesson_review` | boolean | false | FR-039 |
| `memory_ceiling` | int | 200 | 10–1,000 |
| `tool_selection_enabled` | boolean | true | false = send all usable tools (FR-053) |
| `tool_limit_count` | int | 12 | 1–64 |
| `tool_limit_tokens` | int | 1,500 | 200–20,000 |
| `pinned_tool_keys` | text[] | `{}` | ≤ 20 keys; must be assignable tool keys (validated on write; usability evaluated per run) |
| `rev` | int | 1 | +1 on every change; part of the conversation frame key |
| `updated_at` | timestamptz | now() | |

Keeping a Custom copy when switching mode: switching `custom → default/off` keeps `custom_text` (so switching back restores
it). `reset` = `base_mode = default`. The **effective base** of a run:

- `default` → current version: core + (memory rules if persistent) + context line;
- `custom` → `custom_text` + context line. The memory rules are part of the copied text; the platform never edits them (FR-016);
- `off` → nothing.

## `agents`: added columns

| Column | Type | Default | Purpose |
|---|---|---|---|
| `memory_ref_seq` | int | 0 | monotonic allocator of memory `ref_no` (never reused, R9); incremented under the agent row lock |
| `memory_owner_rev` | int | 0 | +1 on every **owner** memory change (add, edit, delete, clear, bulk delete, approve, reject, teach); frame key (R12) |

## `resources`: added column

| Column | Type | Rules |
|---|---|---|
| `usage_note` | text null | owner's "when to use" note, 1–200 chars after trim (FR-024); empty string stored as null |

## `integrations`: added columns (FR-025/026)

| Column | Type | Rules |
|---|---|---|
| `server_instructions` | text null | server `initialize` instructions; control chars removed, whitespace collapsed, ≤ 4,000 chars; redacted |
| `derived_description` | text null | one line ≤ 160 chars derived without a model (R6) |
| `use_server_description` | boolean default true | owner switch; false → card uses the generic integration line |
| `described_at` | timestamptz null | last capture |

## `agent_memory_items`: added columns (FR-030–FR-045)

| Column | Type | Default / migration | Rules |
|---|---|---|---|
| `type` | text | `fact` | `preference` \| `lesson` \| `fact` |
| `status` | text | `active` | `active` \| `pending` |
| `pending_reason` | text null | | `lesson_review` \| `verbatim_output`; non-null iff `status = pending` |
| `ref_no` | int | backfilled 1..n per agent by `created_at, id`; `agents.memory_ref_seq` set to n | unique (agent_id, ref_no); model sees `m<ref_no>` |
| `origin_kind` | text | from `source_execution_id`: turn → `conversation`, task → `execution`, null → `unknown` | `execution` \| `conversation` \| `owner` \| `unknown` |
| `origin_conversation_id` | uuid null → conversations ON DELETE SET NULL | backfilled from the execution's `conversation_id` | |
| `updated_at` | timestamptz | `created_at` | |
| `last_changed_by` | text | `agent` | `agent` \| `owner` |
| `use_count` | int | 0 | +1 per run/turn injection and per search hit |
| `last_used_at` | timestamptz null | | |
| `last_confirmed_at` | timestamptz | `created_at` | set on create, update, owner edit, approve |
| `content_norm_sha256` | text | sha256(lower(collapse_ws(trim(content)))) | unique (agent_id, content_norm_sha256): no duplicates (FR-035) |

`source_execution_id` is unchanged (FK `ON DELETE SET NULL`). New index `(agent_id, status, last_confirmed_at desc)`.

**Validation**: content 1–4,000 chars after redaction and trim (existing check). Agent writes go through `memory.*` tools, owner
writes through REST. Every write is redacted first, then normalized and hashed.

**State machine** (`packages/domain/src/memory/item-machine.ts`):

```text
               agent save/update (lesson, review on)         owner approve / edit-and-approve
  (none) ──► pending(lesson_review) ─────────────────────────────────────────► active
  (none) ──► pending(verbatim_output)  [agent text shares ≥ 80 chars with untrusted output, any type, any setting]
  (none) ──► active                    [owner add/teach; agent save not caught by the two rules above]
  active ──► pending(lesson_review)    [agent changes an approved lesson while review is on]
  active ──► pending(verbatim_output)  [agent update that copies untrusted output]
  pending ──► (deleted)                [owner reject]
  any     ──► (deleted)                [owner delete / clear / bulk delete; agent memory.remove]
```

Owner edits never produce `pending`. Only `active` items are injected or returned by search (FR-036, FR-040). Agent saves at
`count(*) ≥ memory_ceiling` are refused (`MEMORY_CEILING_REACHED`). Owner adds at the ceiling are refused with the same code
and "delete items first".

## `tool_invocations`: added column

| Column | Type | Rules |
|---|---|---|
| `output_ref` | text null | set iff the text result was excerpted; `o` + 6 Crockford-base32 chars of sha256(id); unique (execution_id, output_ref) |

`truncated` keeps its meaning ("the model saw a cut version"). `result_blob_id` is set whenever `output_ref` is set.

## `tools`: added column and rows

| Column | Type | Rules |
|---|---|---|
| `platform_aid` | boolean default false | aids are never assignable, never listed by `GET /tools`, offered by the platform per run (R13) |

New seeded rows (from `TOOL_CATALOG`): `memory.update`, `memory.remove` (assignable, persistent memory only), and the aids
`tools.find`, `output.read`, `resources.list` (`kind = global`, `platform_aid = true`). Resource tools gain the model-facing
`resource` parameter; their stored `input_schema` accepts `resource` **or** `resourceId` (R7). The migration assigns
`memory.update` and `memory.remove` to every agent that has `memory.save`.

## New table `run_prompts` (FR-003, FR-007, FR-059)

One row per execution, written at its first claim (`start`). Read by every later claim, by the gateway (offered set, excerpt
budget, counters), by the reminder route, and by `GET /executions/:id/prompt`.

| Column | Type | Rules |
|---|---|---|
| `execution_id` | uuid PK → executions ON DELETE CASCADE | |
| `base_mode` | text | `default` \| `custom` \| `off` (handoff turns: `off`) |
| `base_version` | int null → base_prompt_versions | the default version used, or the version a Custom copy was based on; null when off |
| `system_text` | text | exactly what the model receives (instructions are owner text, memory is redacted) |
| `layers` | jsonb | `[{kind: base\|context\|card\|memory\|instructions, tokens}]` + `totalTokens` (zod `PromptLayerSizes`) |
| `memory_item_ids` | uuid[] | injected, in order (refs are resolved for display) |
| `tools_sent` | jsonb | model-facing manifest as sent (zod `ToolManifestEntry[]`) |
| `tool_keys_sent` | text[] | for the offered check |
| `tools_left_out` | jsonb | `[{key, reason}]` (`group_not_selected` \| `over_budget` \| `pin_not_permitted`) |
| `tools_found` | text[] | appended by `tools.find`; ≤ 8 |
| `aids` | text[] | subset of `tools.find`, `output.read`, `resources.list` |
| `selection_active` | boolean | |
| `reductions` | text[] | budget steps applied (R20), shown in the preview and the run detail |
| `excerpt_chars` | int | R16 |
| `reminders_enabled` | boolean | frozen from settings |
| `reminder_sent_at` | timestamptz null | at most one per run (FR-048) |
| `reminder_kind` | text null | `failure` \| `denial` |
| `model_id` | text | for aggregates |
| `context_window` | int null | at assembly |
| `name_rejections` | int default 0 | R19 |
| `permission_denials` | int default 0 | R19 |
| `recovered` | boolean default false | a `succeeded` call after the reminder |
| `aggregated` | boolean default false | set by the terminal hook once folded into `agent_quality_daily` |
| `created_at` | timestamptz | |

Executions created before the migration have no row: their claims, gateway checks and outputs keep the old behaviour.

## New table `conversation_prompt_frames` (FR-004, R12)

| Column | Type | Rules |
|---|---|---|
| `conversation_id` | uuid PK → conversations ON DELETE CASCADE | |
| `frame_key` | text | sha256 of the frame inputs (R12) |
| `request_text` | text | owner's first message, redacted, ≤ 2,000 chars: the selection query for the whole conversation |
| `memory_item_ids` | uuid[] | |
| `memory_layer_text` | text null | rendered snapshot (stable bytes across turns) |
| `memory_owner_rev` | int | rev at selection |
| `tool_keys` | text[] | selection (before found tools) |
| `tools_found` | text[] | grows with `tools.find` across turns (≤ 8 per turn; still filtered to usable at each turn) |
| `built_at`, `refreshed_at` | timestamptz | |
| `refresh_reason` | text null | `memory_changed` \| `memory_item_inactive` \| `tools_changed` \| `date_changed` \| `base_changed` (shown in the turn's prompt record) |

## New table `prompt_tests` (FR-021, R18)

Ephemeral. Never referenced by executions, history, conversations, transcripts or events.

| Column | Type | Rules |
|---|---|---|
| `id` | uuid PK | |
| `owner_id`, `agent_id` | uuid → local_users / agents ON DELETE CASCADE | |
| `group_id` | uuid | the 1–2 tests started together (side by side) |
| `label` | text | `A` \| `B` |
| `config` | jsonb | `{baseMode, customText?}` (zod `PromptTestConfig`) |
| `sample_text` | text | redacted, 1–4,000 chars |
| `system_text`, `tools` | text, jsonb | the assembled request (identical to what a run with that config and request would get) |
| `state` | text | `queued` → `running` → `done` \| `failed`; any → `expired` (sweeper) |
| `result` | jsonb null | `{text, toolCalls: [{name, input, verdict: will_run\|would_ask_approval\|would_be_denied, reason?}], durationMs, promptTokens, outputTokens}` |
| `error` | jsonb null | `{code, message}` (redacted) |
| `token_hash` | bytea | per-test runtime token (sha256), revoked on result |
| `runner_id` | text null | |
| `created_at`, `expires_at` | timestamptz | `expires_at = created_at + 1 h`; rows past it are deleted by the sweeper |

## New table `owner_labels` (FR-060)

| Column | Type | Rules |
|---|---|---|
| `id` | uuid PK | |
| `execution_id` | uuid → executions ON DELETE CASCADE | a task run or a conversation turn |
| `agent_id` | uuid | denormalized for the agent-delete hook |
| `label` | text | `invented` \| `done_without_doing` \| `beyond_request` \| `other` |
| `note` | text null | ≤ 500 chars, redacted |
| `created_at` | timestamptz | |

Unique `(execution_id, label)`. Adding a label increments, and removing it decrements, the matching counter of the
aggregate row of the run's key (`run_prompts` + end day). A run with no `run_prompts` row uses `base_mode = 'unknown'` /
version 0.

## New table `agent_quality_daily` (FR-061/062)

| Column | Type | Rules |
|---|---|---|
| `agent_id` | uuid → agents ON DELETE CASCADE | soft delete handled by the `onAgentDeleted` hook (rows deleted) |
| `day` | date | day of the run's end in the owner's timezone |
| `base_mode` | text | `default` \| `custom` \| `off` \| `unknown` |
| `base_version` | int | 0 when off or unknown |
| `model_id` | text | |
| `runs` | int | runs/turns ended |
| `runs_name_rejection` | int | runs with ≥ 1 name rejection |
| `name_rejections` | int | total |
| `runs_ended_after_failure` | int | reminder needed |
| `runs_recovered` | int | the reminder led to a successful call |
| `runs_permission_denied` | int | runs with ≥ 1 permission denial |
| `label_invented`, `label_done_without_doing`, `label_beyond_request`, `label_other` | int | |

PK `(agent_id, day, base_mode, base_version, model_id)`. No content and no FK to executions: removing runs by retention leaves
the counts (FR-062). Rates are computed on read (`count / runs`).

---

## Execution events (additive)

| Type | Actor | Payload | Shown |
|---|---|---|---|
| `platform.reminder` | platform | `{kind: "failure" \| "denial", code, text}` | timeline + chat as a platform note (FR-048) |

## Audit actions (additive)

`agent.prompt_settings_changed` (mode from → to, custom text sha256, changed fields), `agent.prompt_tested`
(`{promptTestId, configs}`), `provider.credential_used` (existing action, `details.promptTestId`), `memory.item_created`,
`memory.item_updated`, `memory.item_removed`, `memory.item_approved`, `memory.item_rejected`, `memory.cleared` (existing name
`agent.memory_cleared` kept), `memory.bulk_deleted`, `memory.ceiling_reached` (≤ 1 per run), `resource.usage_note_changed`,
`integration.description_switched`, `quality.label_added`, `quality.label_removed`, `settings.updated` (existing, now with
profile fields). Memory audit details carry `{itemId, ref, type, status, actor}`, never the text.

## Migration `0010_004_prompt_memory.sql` (order)

1. Create `base_prompt_versions` (+ immutability trigger). Seed rows are inserted at boot, not in SQL.
2. `ALTER user_settings` (4 nullable columns + checks).
3. Create `agent_prompt_settings`.
4. `ALTER agents` add `memory_ref_seq`, `memory_owner_rev`.
5. `ALTER resources` add `usage_note` (+ check); `ALTER integrations` add 4 columns.
6. `ALTER agent_memory_items` add the columns with defaults, then the backfill:
   - `ref_no` = `row_number() over (partition by agent_id order by created_at, id)`;
   - `agents.memory_ref_seq` = the max per agent;
   - `origin_kind` / `origin_conversation_id` from `source_execution_id` → `executions.conversation_id`;
   - `content_norm_sha256` from the content.

   Exact duplicates found during the backfill keep the oldest row; the others are deleted, with an audit row
   `memory.item_removed` (`{reason: "duplicate_at_migration"}`).

   Then add the unique indexes and checks.
7. `ALTER tools` add `platform_aid`. The new tool rows are seeded at boot, as today. Then the assignment backfill:
   `INSERT INTO agent_tool_assignments SELECT agent_id, <memory.update id> …` for agents with `memory.save`. This runs in the
   tool seed, after the rows exist, and is idempotent.
8. `ALTER tool_invocations` add `output_ref` (+ unique index).
9. Create `run_prompts`, `conversation_prompt_frames`, `prompt_tests`, `owner_labels`, `agent_quality_daily`.

The Drizzle snapshot is regenerated. `node tests/e2e/prepare.ts` (fresh DB) is required after the migration, as in 003.
