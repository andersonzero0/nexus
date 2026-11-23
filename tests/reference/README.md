# Reference task set (spec 004, FR-064)

Measures whether the layered prompt, memory and lean context make **small local models** (≤ 9B on Ollama) invent fewer names,
claim "done" less without evidence, stay inside the request and recover from failures. Contract:
`specs/004-agent-prompt-memory/contracts/reference-set.md`.

```bash
pnpm eval:reference --selftest                                   # offline: every judge fires exactly when it should (also in CI)
pnpm eval:reference --model qwen2.5:3b --repeat 3                # real run: needs the stack + Ollama
pnpm eval:reference --model qwen2.5:3b --configs layered --tasks 'rt-0*' --timeout 120 --out /tmp/ref
```

A real run needs the control plane **and** the agent runtime running locally (`pnpm dev`), Ollama on `127.0.0.1:11434` with the
model pulled, and the owner passphrase in `NEXUS_PASSPHRASE` (a fresh database is set up with it). `NEXUS_URL` (default
`http://127.0.0.1:3000/api`) and `OLLAMA_URL` (default `http://127.0.0.1:11434/v1`) override the addresses; `NEXUS_HARDWARE_NOTE`
goes into the report header. Each run is cancelled after `--timeout` seconds (default 240). The fixture resources get their own "do not ask first" approval policies (nothing else is changed), so use a throwaway stack. Everything is created through the public REST API; nothing reads the database.

## What is here

| File | Role |
|---|---|
| `tasks/rt-*.json` | 32 tasks: 8 name, 6 done, 6 scope, 4 recovery, 4 large-output, 4 tool-choice |
| `scenarios/*.json` | the five scenario definitions (lesson carry-over, find tools, read beyond excerpt, conversation stability, recovery) |
| `judges.ts` | deterministic judges over the records of a run (`invented_name`, `done_without_evidence`, `beyond_request`, `completed`, `recovered`, plus the scenario judges) |
| `fixtures.ts` | agent, folders, terminal, integrations, grants and memory created through REST; `{{log:N:fact}}` expands to a long log whose last line is the fact |
| `report.ts` | rates per configuration, relative change, the SC thresholds (PASS / FAIL / NOT MEASURED), the raw table |
| `selftest/cases.json` | good/bad run records with the verdict each judge must give |

Configurations: `instructions-only` = base Off, tool selection off, reminders off, memory none (the pre-004 prompt, from owner
settings only). `layered` = the defaults. Excerpts apply in both; SC-013 is a counterfactual on the same runs
(Σ min(full output, 32 KB) against what was actually sent).

## Honest limits

- Resource fixtures are host folders, a host terminal and the test MCP server (8 tools per integration); desktops need a
  container image and are not part of the set. "Two integrations × 15 tools" is therefore two servers × 8 tools.
- The self-test runs the judges over recorded run records, not over a scripted-provider run; it proves the judges, not the stack.
- SC-005, SC-011, SC-012 and SC-014 need the scenario runners with a live model; this version computes SC-001–SC-004 and SC-013
  from the task runs and marks the others `NOT MEASURED` in the report.
- Rates over ≤ 32 tasks × a few repeats are noisy with small models; read them as direction, not as precision.
