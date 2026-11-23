# Implementation Plan: Agent Base Prompt, Resource Awareness, Learning Memory and Lean Context

**Branch**: `004-agent-prompt-memory` (spec directory; work continues on `master`) | **Date**: 2026-11-23 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/004-agent-prompt-memory/spec.md` (revision 2)

## Summary

Every run or conversation turn gets a **layered system prompt**, assembled by the control plane at the run's first claim and
frozen for the run. The layers, in order:

1. A versioned platform **base prompt** (v1: 10 numbered rules, plus 3 memory rules for persistent agents, 476 estimated
   tokens), followed by a context line with the date and the owner's profile.
2. A **resource card**: one "what it is / use for" line per resource and integration, with the owner's notes and the MCP
   server's own description, bounded.
3. A **memory layer**: the most relevant active notes, chosen without a model and framed as data.
4. The owner's instructions.

Memory gains types, refs (`m12`), status, origin, upkeep counters, agent update and remove, owner review, verbatim-output
quarantine and **Teach this**. Small-model slips are caught by the platform:

- errors list the valid names;
- a "not offered" check;
- one reminder after a failed or denied last action.

The context stays lean:

- over-limit agents get whole tool groups ranked by relevance, plus `tools.find`;
- outputs reach the model as head/tail excerpts with `output.read`;
- conversations keep their selections in a frame, so the prompt prefix is identical across turns.

The owner sees the exact prompt (preview = run), tries changes with a side-effect-free **Test**, and watches per-version
**quality counters**.

**Technical approach** (details in [research.md](./research.md)):

- **Assembly**: one pure assembler in `packages/domain/src/prompt`, fed by a new control-plane `prompt` module. It runs at the
  `start` claim, the result is persisted in `run_prompts`, and every `continue` claim reuses it. The same function serves
  preview and Test (R1). Three findings from the code drive this: task prompts are re-read on every claim (F2), resource tools
  accept only UUIDs (F3), and memory is loaded but never sent (F4).
- **Base prompt**: versions are code-shipped, seeded into an immutable table, and agent settings live in a lazy 1:1
  `agent_prompt_settings` row, where no row means Default (R2, R5).
- **Card and names**: resource tools get a model-facing `resource` **name** parameter (R7). MCP `getInstructions()` is
  captured at session open and turned into a ≤ 160-char line without a model (R6).
- **Relevance**: a local, deterministic BM25-lite ranks memories and tool groups (R8). Conversations reuse the
  `conversation_prompt_frames` selections (R12).
- **Recovery**: a new transactional internal route `/reminder` (R17).
- **Tools**: `tools.find` hands tools to the runtime through `addedTools` on the tool response (R14). The gateway gains an
  offered-set check (R15), per-model excerpts and `output.read` (R16).
- **Test**: a separate `prompt-tests` queue and runtime worker run one engine step with no execution, while the read-only
  authorizer labels the proposed calls (R18).
- **Quality**: signals counted on `run_prompts` are folded into retention-proof daily aggregates (R19).
- **Measurement**: a reference task set with deterministic judges, opt-in on Ollama, with a scripted self-test (R22).

## Technical Context

**Language/Version**: TypeScript 5.9 (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) on Node.js 24 LTS;
browser ES2022.

**Primary Dependencies**: existing only.

- NestJS 11, Drizzle ORM 0.45 + drizzle-kit, Zod 4, BullMQ + ioredis, Ajv + ajv-formats.
- `@modelcontextprotocol/sdk` 1.32.2: `getInstructions()` is verified present.
- React 19, Vite, HeroUI v3 + Tailwind v4, TanStack Router + Query.

**No new dependency**: BM25, the line diff and base32 are small local functions.

**Storage**:

- PostgreSQL 18. Migration `0010_004_prompt_memory.sql`: additive columns on 7 tables and 7 new tables
  ([data-model.md](./data-model.md)).
- Redis 8: the new BullMQ queue `prompt-tests`.
- BlobStore: more `tool_output` blobs, because the excerpt threshold is per model (≈ 3.2 KB instead of 32 KB). Same retention.

**Testing**: Vitest (unit, integration against Postgres/Redis with the real runtime worker, contracts) and the security suite
(three new files, plus 003 parity unchanged). Also: the canary secret scan, Playwright + axe E2E
(`tests/e2e/us91-prompt-memory.spec.ts`), perf (claim with assembly) and the reference set (`pnpm eval:reference`, scripted
self-test in CI, local-model run opt-in).

**Target Platform**: Linux x86_64 workstation, loopback only, local models (Ollama, ≤ 9B; `qwen2.5:3b` on the 4 GB GPU) and the
scripted provider. No hosted-provider key.

**Project Type**: Local-first web application (SPA + control plane + agent runtime) in the existing monorepo.

**Performance Goals**:

- Prompt assembly ≤ 50 ms p95 with 200 memory items and 60 tools.
- Plain-reply platform overhead stays ≤ 1 s p95 (003 SC-001).
- A follow-up turn's prompt prefix is byte-identical (SC-011; the TTFT gain is measured by the reference set).
- A Test result is shown within the model latency + 1 s (1 s polling).

**Constraints**:

- No model call for relevance, descriptions or excerpts; everything deterministic for the same inputs (preview = run).
- **Zero new authority**: selection, aids, Test and reminders never widen access, and every call still goes through the
  gateway (FR-054).
- Base and instructions are never cut; refuse (`PROMPT_TOO_LARGE`) rather than drop.
- Memory is never a persistent injection channel (SC-009).
- SC-010 parity for agents with no resources, no memory, base Off and tools within the limit.
- Executions started before the migration keep their old behaviour.

**Scale/Scope**: single local user; ≤ 1,000 memory items per agent (default ceiling 200); tens of tools per agent; 9 user
stories, 64 FRs, 16 SCs. Two new control-plane modules (`prompt`, `quality`), the memory module extended, 3 new web feature
folders, 1 migration, 3 internal routes, 1 queue, 1 event type.

All unknowns are resolved in [research.md](./research.md) (F1–F10, R1–R25); no NEEDS CLARIFICATION remains.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

### Pre-research gate — PASS

| Principle / rule | Gate for this feature | Status |
|---|---|---|
| I. Security First (NON-NEGOTIABLE) | Untrusted text (tool/web output, MCP self-descriptions) must not gain authority or persist as instructions; secrets never stored; credential use audited | PASS. Memory: redaction, data framing, verbatim quarantine and optional lesson review. Server text sanitized, bounded, quoted and switchable. Aids scoped to the run and its grants. Test credential use audited. No new access path |
| II. Agent Independence | Prompt, memory and quality belong to the agent, not to an environment | PASS. All keyed by `agent_id`; the card is built per run from current grants |
| III. Separation of Responsibilities | Control plane decides and persists; runtime executes steps; UI renders | PASS. Assembly, selection, reminders and Test labels are in the control plane; the runtime only runs steps (including the one-step Test) and asks for the reminder |
| IV. Modular & Extensible | No provider coupling; MCP behind its port | PASS. Provider-neutral text; generic local ranking; instructions captured inside `McpSessions` |
| V. Type Safety | Strict TS, zod at every boundary and on persisted JSON | PASS. New schemas in `packages/contracts`; `run_prompts` / `prompt_tests` JSON validated |
| VI. Reliability & Durable Execution | Fixed per run, survives restarts, idempotent, explicit failures | PASS. `run_prompts` persisted at the first claim and reused; transactional, idempotent reminder; `PROMPT_TOO_LARGE` is an explicit failure; Test sweeper |
| VII. Observability | The owner sees what the model received and why | PASS. Run prompt record, preview, `platform.reminder` event, memory audit, quality view |
| VIII. Human Control (NON-NEGOTIABLE) | Owner controls; requests ≠ authorization; enforcement not delegated to the model | PASS. The base prompt is advice only; enforcement is unchanged. The owner controls base, memory (review, edit, delete), tools and reminders |
| IX. Frontend | React + TS + Vite; REST only; no authority in the UI | PASS. Preview text, verdicts and rates come from the server |
| X. Testing | Unit, integration, E2E, negative and security cases | PASS. Poisoning, no-side-effect Test, aid scope, allowlist, parity snapshot |
| Workflow | Vertical slice; no unneeded infrastructure; ADR; dependency checks | PASS (one justified addition: the `prompt-tests` queue, see Complexity Tracking). ADR-0010 |
| Frontend design system | HeroUI components verified against docs/MCP; tokens; reduced motion; a11y | PASS. Same procedure as 003 R18 (R23) |

### Post-design re-check (after Phase 1) — PASS

| Principle | Design evidence |
|---|---|
| I | **Memory**: [data-model.md](./data-model.md) item state machine, where `verbatim_output` → pending applies whatever the setting; [prompt-layers.md](./contracts/prompt-layers.md) §5 frames the notes as data; `tests/security/memory-poisoning.test.ts` (SC-009). **Untrusted server text**: §4/§10 (sanitize, ≤ 160, quoted, owner switch). **Aids**: `tools.find` uses the same usable set, `output.read` resolves only same-run or same-conversation refs, and errors and `resources.list` list in-scope names only ([runtime-gateway.md](./contracts/runtime-gateway.md) §2; `tool-aids-scope.test.ts`). **Credentials**: Test decrypts like a claim, audited `provider.credential_used {promptTestId}`. **Canary**: extended to every new store. |
| II | Every new table is keyed by agent, execution or conversation; there is no environment column; the card is rebuilt from grants per run. |
| III | The runtime gains: a mutable tool list (`addedTools`), a reminder *request*, and a one-step Test worker. The control plane keeps the decisions: what is offered, whether a reminder is allowed, what a Test call would do (read-only authorizer). Three internal routes are added to the allowlist; none touches authority ([runtime-gateway.md](./contracts/runtime-gateway.md) §6). |
| IV | Engines are untouched (they receive `system` + tools as before); relevance and excerpts are provider-neutral; MCP instructions are captured behind `McpSessions`. |
| V | Contracts listed per file in [rest-api.md](./contracts/rest-api.md) and [runtime-gateway.md](./contracts/runtime-gateway.md); DB checks mirror the enums ([data-model.md](./data-model.md)). |
| VI | FR-003 via `run_prompts` (continue claims reuse); reminder idempotent under the execution lock; frames keep turn-to-turn stability durable; `prompt_tests` time out and expire; aggregates are written in the terminal-hook transaction, once (`aggregated`). |
| VII | `GET /executions/:id/prompt`, the preview with layer sizes and left-out reasons, `platform.reminder` in timeline and chat, audit of every memory and settings change, quality per version. |
| VIII | Base mode, Custom text, reminders, tool settings and lesson review are owner settings; owner memory edits apply on the next turn (frame refresh); permission decisions stay in the gateway (FR-054). |
| IX | The web consumes `/api` only. The diff view and the Teach pre-fill are presentation; preview, verdicts, rates and stale flags come from the server. |
| X | [quickstart.md](./quickstart.md) gate table: unit, integration, contracts, security (3 new files), secrets, E2E us91 + existing, perf, reference self-test, plus the opt-in local-model measurement. |

No violations. NON-NEGOTIABLE principles I and VIII have no deviations.

## Project Structure

### Documentation (this feature)

```text
specs/004-agent-prompt-memory/
├── plan.md                       # This file
├── research.md                   # Phase 0: findings F1–F10, decisions R1–R25
├── data-model.md                 # Phase 1: tables, columns, state machine, migration order
├── quickstart.md                 # Phase 1: gates and validation scenarios V-P1…V-P9, reference measurement
├── contracts/
│   ├── prompt-layers.md          # exact model-facing texts: base v1, context line, card, memory layer, manifest, excerpt, errors, reminders
│   ├── rest-api.md               # /settings profile, /base-prompts, /agents/:id/prompt*, /prompt-tests, /memory*, /quality, labels
│   ├── runtime-gateway.md        # claim changes, tool-call response fields, gateway steps, /reminder, prompt-tests queue + routes
│   ├── scripted-provider.md      # capture, system/tool assertions, placeholders, new scripts, MCP instructions
│   └── reference-set.md          # task format, judges, scenarios, report
├── checklists/requirements.md
└── tasks.md                      # Phase 2 (/speckit-tasks)
```

### Source Code (repository root): new (+) and changed (~) paths

```text
packages/
├── contracts/src/
│   ├── rest/prompt.ts                    + AgentPromptSettings(+Patch), BasePromptVersion, PromptPreview(+Request), PromptTest*, RunPromptRecord
│   ├── rest/quality.ts                   + Label, QualityView, Rate
│   ├── rest/memory.ts                    ~ MemoryItem (type/status/ref/origin/usage/stale), create/patch/approve/teach/bulk/summary
│   ├── rest/settings.ts                  ~ profile
│   ├── rest/resources.ts, integrations.ts ~ usageNote, selfDescription, IntegrationPatch
│   ├── rest/executions.ts                ~ ExecutionDetail.prompt
│   ├── rest/common.ts                    ~ CUSTOM_BASE_EMPTY, PROMPT_TOO_LARGE, MEMORY_CEILING_REACHED, MEMORY_DUPLICATE, MEMORY_DISABLED, NOTE_TOO_LONG, PROMPT_TEST_LIMIT
│   ├── catalog/tools.ts                  ~ memory.save type, memory.update/remove, aids (platformAid), resource param on resource tools, groups
│   ├── catalog/resource-descriptions.ts  + generic "what it is / use for" lines (FR-023)
│   ├── internal/claim.ts                 ~ agent.reminders, model.excerptChars, memoryItems deprecated
│   ├── internal/gateway.ts               ~ addedTools, denied.code, Reminder*, allowlist +3
│   ├── internal/prompt-test.ts           + queue name, job, PromptTestBundle, result schemas
│   └── ws/events.ts                      ~ platform.reminder
├── domain/src/
│   ├── prompt/                           + estimate, constants, base-versions (v1), context-line, card, memory-layer, relevance (BM25-lite),
│   │                                       tool-selection (groups, pins, budgets, projection), assemble (order, reductions, fit), excerpt,
│   │                                       closest, reminder (texts, classification), integration-description
│   ├── memory/                           + normalize (hash), verbatim (80-char windows), item-machine
│   └── quality/                          + signal codes, aggregate keys, rates
└── testkit/
    ├── src/scripted-provider.ts          ~ requireInSystem/forbidInSystem/requireTools/forbidTools, {{lastOutputRef}}, {{today}}
    ├── src/mcp-server.ts, mcp-cli.ts     ~ instructions option / NEXUS_TEST_MCP_INSTRUCTIONS
    └── scripts/*.json                    + prompt-echo, lesson-save, lesson-apply, memory-edit, memory-poison, resource-names,
                                            tool-not-offered, recover-failure, recover-denied, tools-find, output-read, chat-stable

apps/control-plane/
├── drizzle/0010_004_prompt_memory.sql    + migration (+ snapshot)
└── src/
    ├── infra/db/schema/prompt.ts         + base_prompt_versions, agent_prompt_settings, run_prompts, conversation_prompt_frames, prompt_tests
    ├── infra/db/schema/quality.ts        + owner_labels, agent_quality_daily
    ├── infra/db/schema/{identity,agents,resources,integrations,memory,executions}.ts  ~ additive columns
    ├── infra/db/seeds/base-prompt-seed.ts + seed + hash check at boot; tool-seed.ts ~ new tools, platform_aid, memory tool assignment backfill
    └── modules/
        ├── prompt/                       + module
        │   ├── prompt-context.service.ts         loads inputs (settings, profile, base, grants+resources+notes+integrations, memory, tools, window)
        │   ├── prompt-assembly.service.ts        claim-time assembly + run_prompts write/reuse; conversation frames (R12)
        │   ├── prompt-settings.service.ts/.controller.ts   GET/PATCH settings, dismiss notice, audit
        │   ├── base-prompts.controller.ts        GET current / :version
        │   ├── preview.controller.ts             POST /agents/:id/prompt/preview
        │   ├── prompt-tests.service.ts/.controller.ts/.sweeper.ts   enqueue, internal claim/result, dry labels, expiry
        │   └── run-prompt.repository.ts          read-only access for gateway/reminder/quality (no cycles)
        ├── quality/                      + quality.service (terminal hook fold, labels, onAgentDeleted), quality.controller
        ├── memory/                       ~ memory.service (types, refs, dedupe, ceiling, verbatim, review, update/remove tools, owner REST, teach), memory.controller
        ├── gateway/gateway.service.ts    ~ name resolution + recovery errors, offered check, counters, excerpts + output_ref, denied code
        ├── gateway/platform-aids.ts      + tools.find, output.read, resources.list executors
        ├── executions/lifecycle.service.ts ~ claim uses PromptAssemblyService (start: assemble+persist; continue: reuse); PROMPT_TOO_LARGE
        ├── executions/reminder.service.ts + /reminder (R17)
        ├── executions/access-context.ts  − replaced by domain/prompt/card.ts
        ├── integrations/                 ~ capture getInstructions() in McpSessions; derive line; PATCH /integrations/:id
        ├── resources/                    ~ usageNote
        ├── settings/                     ~ profile fields
        ├── conversations/                ~ first-send estimate includes the frame size (R20); agent-change aspect "prompt"
        ├── providers/providers.service.ts ~ decryptForPromptTest (audited)
        └── internal-api/routes.ts        ~ /reminder, /prompt-tests/:id/claim, /prompt-tests/:id/result

apps/agent-runtime/src/
├── step-loop/step-loop.ts               ~ mutable tools (+addedTools), last-outcome tracking, reminder request
├── gateway-client/client.ts             ~ requestReminder(), claimPromptTest(), postPromptTestResult()
├── worker/prompt-test-worker.ts         + one engine.step per test, 60 s timeout
├── worker/worker.ts, main.ts            ~ start the second worker
└── engine/scripted/scripted-engine.ts   ~ capture system + tool keys; assertions

apps/web/src/
├── features/prompt/                     + api.ts, prompt-tab.tsx (mode, Custom editor, newer-default notice + compare/reset/dismiss),
│                                          preview.tsx (layers, sizes, tools sent/left out, sample request), test-panel.tsx (single / side by side),
│                                          tool-settings.tsx (limit, pins, on/off, reminders), run-prompt-panel.tsx (FR-007)
├── features/quality/                    + api.ts, quality-tab.tsx, label-menu.tsx
├── features/teach/                      + teach-dialog.tsx, model/teach-draft.ts
├── features/agents/memory/              ~ memory-panel (columns, filters, review list, add/edit/bulk, settings), api.ts
├── features/conversations/              ~ reply actions (Teach this, label), platform note entry for platform.reminder
├── features/executions/                 ~ run prompt panel, Teach this, label
├── features/settings/                   ~ profile section
├── features/resources/, integrations/   ~ when-to-use note, server description + switch
├── features/workspace/side/agent-card.tsx ~ tabs Prompt, Quality
└── shared/lib/line-diff.ts              + line-level LCS for the compare view

tests/
├── security/memory-poisoning.test.ts    + SC-009
├── security/prompt-test-no-side-effects.test.ts + SC-016
├── security/tool-aids-scope.test.ts     + FR-046/052/057 negative cases
├── security/internal-api-allowlist.test.ts, secret-canary.test.ts ~
├── e2e/us91-prompt-memory.spec.ts       + V-P1…V-P9 UI paths
├── perf/prompt-assembly.test.ts         + assembly p95; conversation-overhead.test.ts ~ still ≤ 1 s
└── reference/                           + tasks/, scenarios/, run.ts, judges.ts, fixtures.ts, report.ts, README.md (R22)

docs/
├── adr/0010-layered-prompt-and-memory.md + layered prompt at claim, memory governance, tool selection + aids, excerpts, Test path
└── architecture.md, operations.md       ~ prompt layers, base versions, memory review, reference set
```

**Structure Decision**: the same multi-app monorepo as 001–003.

- **Pure rules in `packages/domain`**: prompt texts, assembly, budgets, ranking, selection, excerpts, verbatim check and the
  memory state machine. Every boundary schema lives in `packages/contracts`.
- **Control plane**: two new modules. `prompt` owns assembly, settings, preview and Test. `quality` owns signals, labels and
  aggregates.
- **Extended code**: `memory` gains types, refs, review and the owner REST routes; the gateway gains names, the offered check,
  aids and excerpts.
- **dependency-cruiser rules gain**:
  - `modules/prompt` may import `modules/agents` (tool resolution) but never `modules/gateway`, `modules/adapters` or
    `modules/executions`;
  - `modules/gateway` and `modules/executions` may import `modules/prompt/run-prompt.repository` and
    `prompt-assembly.service` only;
  - `modules/quality` registers into the terminal-hook and `onAgentDeleted` registries, and `executions` / `agents` never
    import it (the existing `no-circular` rule).
- **Locking**: the execution row is locked before the conversation row, as in 003 R6. Memory writes lock the agent row
  (`memory_ref_seq`) after the execution row.

## Delivery order (input for /speckit-tasks)

1. **Foundation**:
   - contracts; migration 0010 + Drizzle schema;
   - domain `prompt/` (estimate, base v1 + immutability test, assemble with all layers optional) and `memory/normalize`;
   - base seed;
   - `PromptContextService` + `PromptAssemblyService` wired into `claim` (`start` persists, `continue` reuses) with only the
     base, the context line and today's card (the existing block, moved);
   - scripted capture + assertions;
   - SC-010 parity snapshot test.
2. **US1 (P1)**: context line + owner profile (API + Settings UI); Default for every agent; version publish behaviour; run
   prompt record API. → **MVP**.
3. **US2**: prompt settings API + audit; Prompt tab (modes, Custom editor, notice/compare/reset/dismiss); preview; Test
   (queue, runtime worker, internal routes, read-only labels, sweeper, UI side by side).
4. **US3**: generic lines; usage notes (resources + integrations); MCP instructions capture + derived line + switch; card
   budget/truncation + `resources.list`; `resource` name parameter + projection.
5. **US4**: memory columns in use; `memory.save` type, `memory.update`/`remove`, refs, dedupe, search changes; selection +
   memory layer + use counters; conversation frames (memory part).
6. **US5**: lesson review, verbatim quarantine, ceiling; owner REST (add/edit/approve/reject/bulk/teach/summary); Memory tab;
   Teach this in chat and the run page; frame refresh on owner change or an inactive item.
7. **US6**: recovery errors (names, closest tools), `TOOL_NOT_OFFERED`, `/reminder` + StepLoop, platform note in timeline
   and chat, reminders switch.
8. **US7**: tool groups, pins, budgets, shortening, `tools.find` + `addedTools`, frame tools part, tool settings UI.
9. **US8**: excerpt budget per model, marker, `output_ref` + blobs, `output.read`, legacy path for pre-004 runs.
10. **US9**: counters in the gateway and the reminder route, terminal fold, labels API + label menu, Quality tab, retention and
    agent-delete behaviour.
11. **Polish**: reference set + self-test (+ one local-model run logged); security files; canary extension; perf; a11y pass;
    ADR-0010; docs; 003 fixtures (base off where exact sizes are asserted); quickstart validation log.

## Requirement → design map

| FRs | Where it is designed |
|---|---|
| FR-001–FR-007 (layers, stability, budgets, meter, record) | [prompt-layers.md](./contracts/prompt-layers.md) §1; research R1, R12, R20; `run_prompts`, `conversation_prompt_frames` |
| FR-008–FR-018 (base, context line, profile, modes, notice, audit) | prompt-layers §2–§3; R2, R4, R5; `base_prompt_versions`, `agent_prompt_settings`, `user_settings.profile_*`; REST settings and base-prompts |
| FR-019–FR-021 (preview, Test) | R1, R18; REST preview and tests; runtime-gateway §5 |
| FR-022–FR-029 (card) | prompt-layers §4, §10; R6, R7; `resources.usage_note`, `integrations.*` |
| FR-030–FR-045 (memory) | prompt-layers §5–§6; R9–R11; data-model memory state machine; REST memory |
| FR-046–FR-048 (recovery) | prompt-layers §8–§9; R7, R15, R17; runtime-gateway §2–§4 |
| FR-049–FR-054 (tool list) | prompt-layers §6; R13–R15 |
| FR-055–FR-058 (outputs) | prompt-layers §7; R16; `tool_invocations.output_ref` |
| FR-059–FR-062 (quality) | R19; `owner_labels`, `agent_quality_daily`; REST quality |
| FR-063–FR-064 (verification) | R21, R22; [scripted-provider.md](./contracts/scripted-provider.md), [reference-set.md](./contracts/reference-set.md) |

## Complexity Tracking

No constitution violations to justify. Choices that add moving parts, each with its simpler alternative:

| Choice | Why needed | Simpler alternative rejected because |
|---|---|---|
| New BullMQ queue `prompt-tests` + runtime worker + 2 internal routes | FR-021 needs a real model reply with no execution, and only the runtime may call models in the reasoning path (Principle III) | Calling the provider from the control plane duplicates engines and breaks layering; a throw-away execution creates events, audit and history (forbidden by FR-021/SC-016) |
| `run_prompts.system_text` stored per run (duplicates the instructions) | FR-003 (continue claims must get the same text), FR-007 (owner sees it), SC-006 (preview = run, checkable) | Re-rendering on demand cannot reproduce the past once memory, settings or grants change |
| `conversation_prompt_frames` (cached selections + rendered memory snapshot) | FR-004 / SC-011: an identical prefix across turns while the agent edits its own memory | Re-selecting each turn changes the prefix on every message; freezing the whole text would ignore owner edits (US5-AS7) |
| Daily aggregates (`agent_quality_daily`) beside per-run counters | FR-062: counts survive retention and hold no content | Computing on read from executions loses history when retention runs |
| Model-facing tool projection (hides `resourceId`, adds `resource`, shortens) separate from the stored validation schema | F3: small models cannot use UUIDs; FR-051 shortening only when selection is active | Changing the stored schemas would break existing scripts and in-flight runs |

SC-013's baseline is computed counterfactually from stored full outputs ([reference-set.md](./contracts/reference-set.md)), so no
legacy switch or hidden setting is added.
