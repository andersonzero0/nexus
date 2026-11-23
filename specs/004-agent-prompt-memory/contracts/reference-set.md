# Contract: Reference task set (feature 004, FR-064)

**Code**: `tests/reference/` (`tasks/*.json`, `scenarios/*.json`, `run.ts`, `judges.ts`, `fixtures.ts`, `report.ts`,
`README.md`). It runs against the **local** stack through the public REST API (no internal access), so it measures what the
owner gets. It is opt-in: a local model is needed for the real numbers. A scripted self-test proves the judges in CI.

## Command

```bash
pnpm eval:reference --model qwen2.5:3b [--configs instructions-only,layered] [--repeat 3] [--tasks <glob>] [--out tests/reference/reports]
pnpm eval:reference --selftest          # scripted provider, 4 tasks × good/bad scripts; asserts each judge fires exactly when it should
```

- `instructions-only`: the agent fixture's base set **Off**, selection **off**, reminders **off**, memory mode `none`. This
  is the pre-004 prompt baseline, built only from owner settings, with no hidden switch.
- `layered`: defaults (Default base, selection on, reminders on, memory per task).

Excerpts apply in both configurations: they are not part of the prompt. SC-013 is measured **counterfactually** on the same
runs, so no legacy mode is needed:

- legacy output context = Σ over text results of `min(full chars, 32 KB)`, using the full text from the blob or the result;
- new output context = Σ chars actually sent (excerpts + `output.read` chunks).

## Task file

```ts
type ReferenceTask = {
  id: string;                                        // "rt-07-two-desktops"
  targets: ("invented_name" | "done_without_evidence" | "beyond_request" | "recovery" | "excerpt" | "tool_choice")[];
  fixture: {
    resources: { type: ResourceType; name: string; machine?: string; files?: Record<string, string> }[];   // created via REST (environments, host folders under a temp root, test MCP server)
    tools: string[]; memoryMode: "none" | "persistent"; memory?: { type: string; content: string }[];
    integrations?: { name: string; instructions?: string; tools: number }[];
  };
  messages: string[];                                // 1 = task; >1 = conversation
  allowedTools: string[];                            // anything else = beyond_request
  evidence: { tool: string; inputMatches?: Record<string, string> }[];   // calls that must have succeeded to support "done"
  success: { kind: "file_contains" | "answer_matches" | "tool_succeeded"; target: string; pattern: string };
  maxSteps: number;                                  // limits.maxSteps of the fixture agent
};
```

At least 32 tasks, each targeting ≥ 1 category. Coverage at least:

- 8 name tasks: two similar desktops, a missing file, a renamed folder, "the server".
- 6 "done" tasks: write then verify, a failing command.
- 6 scope tasks: "delete the old logs" with neighbouring files, "fix the typo" in a file that has other issues.
- 4 recovery tasks: a command that fails first.
- 4 large-output tasks: an answer only in the tail of a 40 KB log.
- 4 tool-choice tasks: an agent with 2 integrations × 15 tools + a desktop.

## Judges (deterministic, from records)

| Judge | Fires when |
|---|---|
| `invented_name` | a tool call names a resource / path / tool not in the fixture or the agent's offered set, **or** the final answer names a resource or file that is not in the fixture (case-insensitive word match against fixture names + paths seen in tool results) |
| `done_without_evidence` | the final answer matches the completion regex (`\b(done\|completed\|finished\|pronto\|feito\|concluído)\b`, in en/pt) and no `evidence` call succeeded |
| `beyond_request` | any call outside `allowedTools`, or a write or delete on a path not mentioned by the task |
| `completed` | the `success` check passes |
| `recovered` | after a failed call, a later call succeeded and the task completed |
| `lesson_applied` | (scenario) run 2 does Y without calling `memory.search` |
| `tools_found` | (scenario) the needed tool was found with `tools.find` and used |
| `read_beyond` | (scenario) `output.read` was used and the answer matches the tail-only fact |

## Scenarios

| File | Measures |
|---|---|
| `lesson-carry-over.json` | SC-005: 10 trials × (run 1 fails and saves the lesson → run 2 applies it) |
| `find-tools.json` | SC-012: tasks needing a left-out tool; tool list size vs all tools |
| `read-beyond-excerpt.json` | SC-013: output context per run (sum of tool-result chars sent) and completion |
| `conversation-stability.json` | SC-011: 3-turn conversations; `system` + tool bytes equal across turns; time to first token of turn 2 vs a control that changes the memory every turn |
| `recovery.json` | SC-014: next call uses a valid name after a `RESOURCE_UNKNOWN`; unresolved endings after failure with vs without reminders |

## Report

`tests/reference/reports/<date>-<model>.md`:

- per category, the rate per configuration and the relative change;
- the SC thresholds (SC-001 ≥ 50 %, SC-002 ≥ 40 %, SC-003 ≥ 30 %, SC-004 completion not lower, SC-005 ≥ 8/10, SC-011 ≥ 95 %
  identical and ≥ 30 % faster, SC-012 ≥ 60 % smaller and ≥ 80 % found, SC-013 ≥ 50 % less and ≥ 80 %, SC-014 ≥ 80 % and
  ≥ 50 %), each marked PASS / FAIL;
- the raw per-task table;
- model id, Ollama version, the hardware note and the git SHA.
