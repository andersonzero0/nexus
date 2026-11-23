# Contract: REST API additions (feature 004)

**Base, auth, CSRF, errors, pagination, confirmation**: unchanged from
[001 rest-api.md](../../001-nexus-agent-os/contracts/rest-api.md). **Schemas**: zod 4 in `packages/contracts/src/rest/prompt.ts`
(new), `rest/quality.ts` (new), `rest/memory.ts`, `rest/settings.ts`, `rest/resources.ts`, `rest/integrations.ts`,
`rest/executions.ts` (changed, additive); OpenAPI regenerated. Every change to an existing schema is **additive**. No route here
reads or changes grants, policies or approvals. Texts written by the owner or the agent are redacted before storage.

## New error codes

| Code | HTTP | When |
|---|---|---|
| `CUSTOM_BASE_EMPTY` | 422 | Custom base saved with empty text; `message` points to Off (FR-016, US2-AS6) |
| `PROMPT_TOO_LARGE` | 409 | the assembled prompt does not fit the model window after every reduction (FR-005); `context: {estimateTokens, limitTokens, windowTokens, modelId}`. Also used as the failure code of a run refused at claim. |
| `MEMORY_CEILING_REACHED` | 409 | owner add at the item ceiling; `context: {count, ceiling}` |
| `MEMORY_DUPLICATE` | 409 | owner add/edit equal (normalized) to another item; `context: {ref}` |
| `NOTE_TOO_LONG` | 422 | usage note > 200 chars; `context: {max: 200}` (edge case) |
| `PROMPT_TEST_LIMIT` | 409 | more than 4 tests queued or running for the owner |
| `MEMORY_DISABLED` | 409 | owner add/teach on an agent without persistent memory (items are kept, FR-045) |

Reused: `NOT_FOUND`, `VALIDATION_FAILED`, `VERSION_CONFLICT`, `AGENT_DELETED`, `PROVIDER_CREDENTIAL_MISSING`,
`MODEL_UNAVAILABLE`. Tool-level codes (`TOOL_NOT_OFFERED`, `RESOURCE_UNKNOWN`, `MEMORY_*`, `OUTPUT_REF_UNKNOWN`) are tool
results, not HTTP errors ([prompt-layers.md §8](./prompt-layers.md)).

## Owner profile (FR-013): `GET /settings`, `PATCH /settings` (changed)

`UserSettings` gains `profile: {addressAs: string|null, language: string|null, timezone: string|null, units: "metric"|"imperial"|null}`
and `profileTimezoneEffective: string` (read-only: the profile's or the host's). PATCH accepts `profile` (partial; `null`
clears). An invalid IANA timezone → `VALIDATION_FAILED` at `profile.timezone`. Audited as `settings.updated`.

## Base prompts

| Route | Response |
|---|---|
| `GET /base-prompts/current` | `{version, publishedAt, coreText, memoryRulesText, tokens: {core, withMemoryRules}}` |
| `GET /base-prompts/:version` | same shape for any published version (comparison, FR-017) |

## Agent prompt settings (FR-014–FR-018, FR-039, FR-043, FR-048, FR-053)

`GET /agents/:id/prompt-settings` →

```ts
type AgentPromptSettings = {
  baseMode: "default" | "custom" | "off";
  customText: string | null;                 // kept while not in custom mode, so switching back restores it
  customBasedOnVersion: number | null;
  currentDefaultVersion: number;
  newerDefault: { version: number; publishedAt: string } | null;   // custom only, current > basedOn and ≠ dismissed
  remindersEnabled: boolean;
  memory: { lessonReview: boolean; ceiling: number };
  tools: { selectionEnabled: boolean; limitCount: number; limitTokens: number; pinned: string[] };
  rev: number;
};
```

`PATCH /agents/:id/prompt-settings` (partial, `rev` optional for optimistic concurrency → `409 VERSION_CONFLICT` on
mismatch):

- `{baseMode: "custom"}` without `customText` and with no stored copy → the copy of the current default is created
  (FR-016).
- `{baseMode: "custom", customText: ""}` → `422 CUSTOM_BASE_EMPTY`.
- `{baseMode: "default"}` = reset.
- `pinned`: unknown or non-assignable keys → `VALIDATION_FAILED`.
- Ranges as in [data-model](../data-model.md#new-table-agent_prompt_settings-fr-014fr-018-fr-039-fr-043-fr-048-fr-053).

Audited as `agent.prompt_settings_changed`. Applies from the next run or turn.

`POST /agents/:id/prompt-settings/dismiss-notice` → hides the notice until the next version (FR-017). Idempotent.

## Preview (FR-019/020) and Test (FR-021)

`POST /agents/:id/prompt/preview`, body `{sampleRequest?: string ≤ 4000, override?: {baseMode, customText?}}` (override =
unsaved edits; nothing is stored) →

```ts
type PromptPreview = {
  layers: { kind: "base" | "context" | "card" | "memory" | "instructions"; text: string; tokens: number }[];  // in order; absent layers omitted
  system: string;                         // exactly layers.map(text) joined as the model receives it
  totalTokens: number;
  tools: { sent: { key: string; tokens: number; why: "all" | "platform_pin" | "pinned" | "group" | "aid"; group?: string }[];
           leftOut: { key: string; reason: "group_not_selected" | "over_budget" | "pin_not_permitted" | "not_usable"; detail?: string }[];
           totalTokens: number; selectionActive: boolean };
  memory: { ref: string; type: string; score: number }[];
  reductions: string[];
  fits: boolean; limitTokens: number | null; windowTokens: number | null;
  sampleRequestUsed: boolean;             // false → "selection shown for an empty request" (FR-020)
  basedOnCurrentGrants: true;             // edge case: renamed/removed resources
  baseVersion: number | null;
};
```

`POST /agents/:id/prompt/tests`, body `{sampleMessage: string 1–4000, configs: [{label: "A"|"B", baseMode, customText?}] (1–2)}`
→ `202 {groupId, tests: [{id, label}]}`. Creates no execution, conversation, history entry, transcript, invocation or event
(SC-016). Audited as `agent.prompt_tested`.

`GET /prompt-tests/:id` →
`{id, label, state: "queued"|"running"|"done"|"failed"|"expired", config, promptTokens, result?: {text, toolCalls: [{name, input, verdict: "will_run"|"would_ask_approval"|"would_be_denied", reason?}], durationMs, outputTokens}, error?}`.
Tool inputs are masked like approvals (`sensitiveParams`). Rows expire after 1 h → `404`.

## Run prompt record (FR-007)

`GET /executions/:id/prompt` (tasks and turns) →
`{baseMode, baseVersion, layers: [{kind, tokens}], totalTokens, system, memory: [{ref, type, itemId|null}], toolsSent: string[],
toolsFound: string[], aids: string[], toolsLeftOut: [...], reductions, excerptChars, reminder: {sentAt, kind} | null, frameRefresh: string | null}`.
`404` for executions without a record (started before 004). `ExecutionDetail` gains `prompt: {baseMode, baseVersion} | null`.

## Memory (FR-030–FR-045): `/agents/:id/memory` (changed)

```ts
type MemoryItem = {
  id: string; ref: string;                       // "m12"
  content: string; type: "preference" | "lesson" | "fact";
  status: "active" | "pending"; pendingReason: "lesson_review" | "verbatim_output" | null;
  origin: { kind: "execution" | "conversation" | "owner" | "unknown"; executionId: string | null; conversationId: string | null };
  createdAt: string; updatedAt: string; lastChangedBy: "agent" | "owner";
  useCount: number; lastUsedAt: string | null; lastConfirmedAt: string;
  stale: { unused: boolean; unconfirmed: boolean };   // unused ≥ 60 d (or never used and created ≥ 60 d ago); unconfirmed fact ≥ 90 d
};
```

| Route | Body / query | Notes |
|---|---|---|
| `GET /agents/:id/memory` | `?status=&type=&stale=unused\|unconfirmed` | all items (old fields kept: `sourceExecutionId`) |
| `GET /agents/:id/memory/summary` | — | `{count, ceiling, pending, ceilingReachedAt: string\|null, memoryMode}` |
| `POST /agents/:id/memory` | `{content, type}` | owner add, active immediately; `MEMORY_CEILING_REACHED`, `MEMORY_DUPLICATE` |
| `PATCH /agents/:id/memory/:itemId` | `{content?, type?}` | owner edit, active immediately, `last_confirmed_at = now` |
| `DELETE /agents/:id/memory/:itemId` | — | existing |
| `DELETE /agents/:id/memory` | — | existing (clear all) |
| `POST /agents/:id/memory/bulk-delete` | `{ids: uuid[] 1–500}` | FR-043 |
| `POST /agents/:id/memory/:itemId/approve` | `{content?, type?}` | pending → active (edit-and-approve when a body is given) |
| `POST /agents/:id/memory/:itemId/reject` | — | pending → deleted |
| `POST /agents/:id/memory/teach` | `{content, type: "lesson"\|"preference", executionId?: uuid, conversationId?: uuid}` | origin `owner`, linked; active immediately (FR-042) |

Every owner change bumps `agents.memory_owner_rev` and is audited (FR-044). On a non-persistent agent, every route still lists
or removes items (they are kept, FR-045), but `POST` / `teach` → `409 MEMORY_DISABLED`.

## Resources and integrations (FR-024–FR-026)

- `PATCH /resources/:id` accepts `usageNote: string|null` (≤ 200 → else `422 NOTE_TOO_LONG`). `Resource` gains `usageNote`.
  Audited as `resource.usage_note_changed`.
- `IntegrationDetail` gains
  `selfDescription: {serverInstructions: string|null, derivedLine: string|null, useServerDescription: boolean, describedAt: string|null}`
  and `usageNote`. `PATCH /integrations/:id` (new; today only tool patches exist) accepts `{useServerDescription?: boolean, usageNote?: string|null}`.
  Audited as `integration.description_switched` / `resource.usage_note_changed`.

## Quality (FR-059–FR-062)

| Route | Body / query | Response |
|---|---|---|
| `POST /executions/:id/labels` | `{label: "invented"\|"done_without_doing"\|"beyond_request"\|"other", note?: string ≤ 500}` | `201 {label, note, createdAt}`; idempotent per (execution, label) |
| `DELETE /executions/:id/labels/:label` | — | `204` |
| `GET /executions/:id/labels` | — | `[{label, note, createdAt}]` |
| `GET /agents/:id/quality` | `?from=YYYY-MM-DD&to=YYYY-MM-DD` (default the last 30 days, owner timezone) | see below |

```ts
type QualityView = {
  period: { from: string; to: string };
  totals: QualityRow;
  byBase: (QualityRow & { baseMode: string; baseVersion: number })[];
  byModel: (QualityRow & { modelId: string })[];
  current: { baseMode: string; baseVersion: number } | null;
  comparison: { current: QualityRow; previous: QualityRow | null; previousVersion: number | null } | null;  // FR-061
};
type QualityRow = { runs: number; nameRejection: Rate; endedAfterFailure: Rate; recovered: Rate; permissionDenied: Rate;
                    labels: { invented: Rate; doneWithoutDoing: Rate; beyondRequest: Rate; other: Rate } };
type Rate = { count: number; rate: number | null };   // rate = count / runs, null when runs = 0
```

## Tools catalog (changed)

`GET /tools` excludes `platform_aid` tools. `ToolSummary` gains `group: string` (`type:<resourceType>` | `integration:<id>` |
`utility` | `memory`) for the pinned-tools picker.
