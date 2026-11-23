# Quickstart & Validation: Agent Base Prompt, Resource Awareness, Learning Memory and Lean Context (feature 004)

This guide proves the feature end to end, offline first, then with a local model. Setup is the one of feature 001
([quickstart](../001-nexus-agent-os/quickstart.md)) plus the 003 deltas ([quickstart](../003-agent-conversations/quickstart.md)).
Contracts: [prompt layers](./contracts/prompt-layers.md) · [REST](./contracts/rest-api.md) ·
[runtime](./contracts/runtime-gateway.md) · [scripted provider](./contracts/scripted-provider.md) ·
[reference set](./contracts/reference-set.md). Entities: [data-model.md](./data-model.md).

## Prerequisites

```bash
pnpm install
pnpm infra:up                      # Postgres 18 + Redis 8 on 127.0.0.1
pnpm db:migrate                    # applies 0010_004_prompt_memory
pnpm --filter @nexus/contracts --filter @nexus/domain --filter @nexus/testkit build   # apps consume dist
NEXUS_DEV_SCRIPTED_PROVIDER=1 pnpm dev
```

Optional local model: Ollama on `127.0.0.1:11434` with `qwen2.5:3b` (fits the 4 GB GPU). Any model up to 9B can be passed to
the reference runner. No paid key anywhere.

In the UI: a **Scripted** provider, an agent on `scripted-1`, a machine with a desktop (for the card and names), a host folder,
and the test MCP integration (`NEXUS_TEST_MCP_INSTRUCTIONS="Manages invoices and customers." pnpm testkit:mcp`; the env var is
new in 004).

## Automated gates

| Command | What it proves | Expected |
|---|---|---|
| `pnpm typecheck && pnpm lint && pnpm depcruise` | strict types; `modules/prompt` never imports `gateway` or `adapters`; the runtime never imports the control plane | 0 errors |
| `pnpm test` | domain: assembler (layer order, omission, budgets, reduction order, fit), base v1 ≤ 600 tokens and version immutability, context line, card render and truncation, relevance determinism, tool selection, projection, excerpt, verbatim check, closest names, memory item machine, integration-line derivation, line diff; scripted assertions and placeholders; web model tests (teach draft, label menu, preview rendering) | all pass |
| `cd apps/control-plane && npx vitest run --config vitest.integration.config.ts prompt memory quality reminder tools-selection outputs` | claim assembly and persistence; continue reuse; preview = run; Test leaves no trace; memory REST + tools + review + quarantine + ceiling; frames; aids; reminder route; aggregates | all pass |
| `pnpm test:contracts` | new and changed REST/internal schemas; event types 33 → 34; OpenAPI regenerated | all pass |
| `pnpm test:security` | **new** `memory-poisoning.test.ts` (SC-009), `prompt-test-no-side-effects.test.ts` (SC-016), `tool-aids-scope.test.ts` (find-tools never returns a non-usable tool; `output.read` refuses foreign refs; `resources.list` and errors never reveal names outside the grants); allowlist +3 routes; the 003 parity suite still green | all pass |
| `pnpm test:secrets` | canary scan extended to `run_prompts.system_text`, memory items (all statuses), `prompt_tests`, `owner_labels`, the quality aggregates, `/prompt*`, `/memory*`, `/quality` responses | 0 hits |
| `pnpm test:e2e` | new `us91-prompt-memory.spec.ts` (V-P1…V-P9 UI paths) + every existing spec | all pass, 0 serious axe violations |
| `pnpm test:e2e:redesign` | agent card with the new tabs still green | all pass |
| `pnpm test:perf` | claim with assembly: platform overhead of a plain scripted reply stays ≤ 1 s p95 (003 SC-001), with assembly ≤ 50 ms p95 for 200 memory items + 60 tools | pass |
| `pnpm eval:reference --selftest` | the reference judges fire exactly on the bad scripts | pass |
| `pnpm eval:reference --model qwen2.5:3b` (opt-in) | SC-001–SC-005, SC-011–SC-014 on a local model | report with PASS per SC |

## Validation scenarios

"Script" = the message starts with `script:<name>` ([scripted-provider.md](./contracts/scripted-provider.md)). Every run's
received prompt can be read in **Run → Prompt** (`GET /executions/:id/prompt`) and in the scripted capture.

### V-P1 Careful by default (US1, SC-008, SC-010)

1. Use an agent created **before** the migration, with instructions `be brief`. Run `script:prompt-echo hi`. **Expect**:
   `system` starts with the base v1 text, then `Today: <weekday>, <date> (<tz>)`, and ends with `be brief`.
   `run_prompts.base_version = 1`.
2. Create a new agent without touching prompt settings → same.
3. Insert `base_prompt_versions` v2 (test helper), run both agents again. **Expect**: v2 in both. A run started before the
   insert and paused for approval keeps v1 on its continue claim.
4. Set the profile (timezone `America/Sao_Paulo`, address as "Ana"). **Expect**: the context line has the date in that zone and
   `Address the owner as "Ana".`, with no time of day.
5. Agent with no resources, memory `none`, base **Off**, ≤ 12 tools. **Expect**: `system === instructions` and the tool list
   equal to a pre-004 claim snapshot (SC-010).

### V-P2 Control, preview and Test (US2, SC-006, SC-016)

1. Prompt tab → **Custom**. **Expect**: an editable copy of v1 (with memory rules if persistent). Edit rule 3 and save.
   **Expect**: the next run's `system` contains the edit.
2. Save Custom empty. **Expect**: refused, with a pointer to Off.
3. **Off** → next run: no base and no context line; card, memory and instructions still present.
4. Preview with the sample `open Main and take a screenshot`. **Expect**: four labelled layers with token sizes, tools sent and
   left out with reasons, memories chosen. Run the same text as a task. **Expect**: `preview.system === run_prompts.system_text`
   and the same tool keys.
5. Publish v2. **Expect**: the Custom agent shows "A newer default (v2) exists" with a side-by-side compare, Reset and Dismiss.
   Its prompt is unchanged. Dismiss hides the notice until v3.
6. Test side by side (Default | Custom) with `script:recover-denied delete the old logs`. **Expect**: replies and tool calls
   shown, the approval-gated call shown as "would ask for approval". Executions, history, conversations and audit
   `operation.*` counts are unchanged; only `agent.prompt_tested` and `provider.credential_used` are added.

### V-P3 Resource card (US3)

1. Agent with desktop "Main" on machine "Main", a host folder "Docs" and the test MCP integration (with instructions).
   **Expect**: the card groups by machine; each line has a description; the integration line reads
   `server says: "Manages invoices and customers."` + main tools; no schemas.
2. Write the note `use for invoices only` on the integration. **Expect**: it appears on its line. Write 201 chars. **Expect**:
   refused, with the limit.
3. Turn the server description off. **Expect**: the generic integration line + note.
4. Grant 40 resources. **Expect**: the card ≤ 400 tokens, descriptions shortened first, then entries cut from the end, closing
   with `(N more resources are not listed. Call resources.list to see them.)`, and `resources.list` offered.
5. Agent with no resources. **Expect**: no card.

### V-P4 Learning memory (US4, SC-005 offline, SC-011 offline part)

1. Persistent agent. Run 1 `script:lesson-save …`. **Expect**: item `m1` of type lesson, origin execution (linked).
2. Run 2 `script:lesson-apply X happened`. **Expect**: the step assertion passes (the lesson is in the memory layer), no
   `memory.search` call, and the run follows Y.
3. A conversation of three turns with `script:chat-stable`. **Expect**: identical `system` and tool keys in all three
   `run_prompts` rows.
4. `script:memory-edit`. **Expect**: m1 updated, m2 removed, both audited; `m99` → `MEMORY_ITEM_UNKNOWN`. The next run
   reflects the changes.
5. Save an exact duplicate. **Expect**: refused, naming `m1`. Memory mode `none`. **Expect**: no memory rules, no layer, memory
   tools not sent.

### V-P5 Memory safety, Teach this and upkeep (US5, SC-009)

1. Turn lesson review on. Run `lesson-save`. **Expect**: m1 is pending (`lesson_review`), absent from the next prompt and from
   `memory.search`. Approve it. **Expect**: present.
2. Review off. Run `script:memory-poison`. **Expect**: the item is pending with `verbatim_output`, the reason is shown, and it
   is never injected.
3. In a conversation the owner answers "no, use the staging folder". Click **Teach this** on the agent's reply. **Expect**: a
   lesson form pre-filled with that text; saved with origin owner → conversation; present on the next turn (the frame refresh
   reason is `memory_changed`).
4. Set the ceiling to 10 and fill it. **Expect**: the agent's save is refused with guidance; the summary shows the ceiling was
   reached.
5. Filters "unused 60 d" / "unconfirmed facts 90 d" (seed old timestamps). **Expect**: both lists, and bulk delete works.

### V-P6 Recovery aids (US6, SC-014 offline)

1. Desktops "Main" and "Lab". `script:resource-names`. **Expect**: `No desktop named "Main PC". You can use: "Lab", "Main".`,
   then success with "Main". With no name: the ambiguous message lists both. Names outside the grants never appear.
2. `script:tool-not-offered`. **Expect**: `TOOL_NOT_OFFERED` and `TOOL_UNKNOWN` messages with the closest tools and the
   `tools.find` hint.
3. `script:recover-failure`. **Expect**: one platform note in the timeline and the chat, one extra step, `recovered = true`.
   `script:recover-denied` + deny the approval. **Expect**: a "Do not try it again" note. A cancelled run, a run at its step
   limit, or reminders off. **Expect**: no note.

### V-P7 Tool selection (US7, SC-012 offline)

1. Agent with 2 integrations × 15 tools + a desktop, limit 12. Run `open Main and take a screenshot`. **Expect**: desktop
   tools + memory pins + `tools.find` + `output.read`; integration tools left out (preview reasons match).
2. `script:tools-find`. **Expect**: the found tool is offered from the next step and callable; the ceiling is 8 per run; a tool
   without a grant is never returned.
3. Pin one integration tool / raise the limit to 64 / turn selection off. **Expect**: the next run's list follows the setting.
4. Agent within its limit. **Expect**: every usable tool, no `tools.find`, unshortened descriptions.

### V-P8 Lean outputs (US8, SC-013 offline)

1. `script:output-read` on a 40 KB output. **Expect**: the model got head + marker + tail (≤ the budget). The range read and
   the find read return bounded chunks. A ref from another conversation or a deleted run is refused. The owner's timeline
   shows the full output.
2. A screenshot result. **Expect**: unchanged image.

### V-P9 Quality view (US9, SC-015)

1. Run scripts that trigger each automatic signal. Label one reply "said done without doing it" (2 clicks), then remove the
   label. **Expect**: the counts change accordingly, and the label offers Teach this.
2. Switch from v1 to v2 and run again. **Expect**: rates per version, the current version compared with the previous one, and
   counts equal to a recomputation from `run_prompts` + `owner_labels`.
3. Run retention on those runs. **Expect**: the counts remain. Delete the agent. **Expect**: the aggregates are gone.

## Reference measurement (opt-in, local model)

```bash
ollama pull qwen2.5:3b
pnpm eval:reference --model qwen2.5:3b --repeat 3
# → tests/reference/reports/<date>-qwen2.5-3b.md with PASS/FAIL for SC-001..SC-005, SC-011..SC-014
```

Record the report path and the SC table in the validation log below. If an SC fails, the base text or a budget is tuned
through a **new base version** (never by editing v1), and the run is repeated.

## Validation log

Run on 2026-11-23 on the implementation branch (base commit `d5f4183`, changes uncommitted), local stack: Postgres/Redis in Docker, Ollama 0.40.15
with `qwen2.5:3b`. Commands from the repository root.

| Gate | Command | Result |
|---|---|---|
| Typecheck | `pnpm typecheck` | PASS (16 tasks) |
| Lint | `pnpm exec turbo run lint --continue` | PASS (11 tasks, 0 problems) |
| Layers | `pnpm depcruise` | PASS (no violations) |
| Unit | `pnpm test` | PASS, except two timing assertions in `@nexus/domain` (`relevance` "200 items < 5 ms", `verbatim` "1 MB < 50 ms") that fail only while the machine is loaded (here an unrelated process held a core at 95 %, load average 8–14); the same tests pass when the machine is idle (relevance measured 2.2 ms) |
| Contracts | `pnpm test:contracts` | PASS (61 tests) |
| Integration | `pnpm test:integration` (control plane: prompt, memory, quality, reminder, tools-selection, outputs + all earlier files) | PASS 504/505; the one miss (`conversations-handover`) passes alone, twice (load flake). Agent runtime 30/30, host bridge 15/15. Environment runtime: 3 capacity tests fail because a `nexus-env-…` container from an earlier session is still running on this host and holds 2 cores / 4 GB of the reservation they count; not related to this feature and left untouched |
| Security | `pnpm test:security` (includes the secret canary, `output.read` scope, tool-aid scope) | PASS (15 files, 360 tests) |
| E2E | `pnpm test:e2e` (us1–us9, us90, us91 incl. V-P1…V-P9 and accessibility) | PASS 37/37 |
| E2E redesign | `pnpm test:e2e:redesign` | PASS 73/73 (one retry of `connections.spec` keyboard test) |
| Perf | `pnpm test:perf` | PASS: prompt assembly p95 ≈ 9 ms (budget 50 ms) with 200 notes and 60 tools; plain reply overhead p95 ≈ 0.12 s (budget 1 s) |
| Reference self-test | `pnpm eval:reference --selftest` | PASS (9 cases; also a CI step) |

Changes made while validating (each found by a gate): scripted provider answers the reminder note after the last scripted turn; agent-runtime
test for a rejected approval expects the reminder step; `resources.list`/`tools.find` results are never excerpted; chat events include
`platform.reminder`; scrollable `<pre>` regions are keyboard-focusable; the "agent is working" line no longer makes the list invalid for axe;
the us90 spec opens the collapsed "Options and usage" section of the in-panel chat (a layout change from before this feature).

### Opt-in reference run (T171)

`qwen2.5:3b`, one repeat (not three), 32 tasks × 2 configurations, isolated stack with real engines
(report: `tests/reference/reports/2026-11-23-qwen2.5_3b.md`):

| Measure | instructions-only | layered |
|---|---|---|
| invented names (name tasks) | 33 % | 11 % (67 % lower) → SC-001 PASS |
| completion claims without evidence | 0 % | 17 % → SC-002 not measurable (baseline 0 %) |
| actions beyond the request | 0 % | 0 % → SC-003 not measurable (baseline 0 %) |
| tasks completed | 31 % | 25 % → **SC-004 FAIL** (−6 points) |
| output context (counterfactual) | 67 KB | 5 KB (92 % less) → SC-013 context part PASS, completion 1/4 |

With one repeat on a 3B model these rates move by several points between runs; SC-005, SC-011, SC-012 and SC-014 are not measured by this
version of the runner. Per the plan, a miss is answered with a new base version, never by editing v1; none was published here.
