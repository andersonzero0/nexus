# Contract: Scripted provider extensions (feature 004, FR-063)

**Code**: `packages/testkit/src/scripted-provider.ts`, `apps/agent-runtime/src/engine/scripted/scripted-engine.ts`,
`packages/testkit/src/mcp-server.ts`. Dev/test only (`NEXUS_DEV_SCRIPTED_PROVIDER=1`), as today. All additions are optional;
existing scripts behave exactly as before.

## Request capture

The scripted engine adds what it received to its step capture:

```ts
capture.request = { provider: "scripted", model, system: string, tools: string[] /* keys, in order */ }
```

The capture is stored by the existing captures path when capture is enabled. Tests compare `capture.request.system` with
`GET /executions/:id/prompt` → `system` and with the preview for the same inputs (SC-006).

## Schema additions (per turn)

```ts
type ScriptTurn = {
  /* … 001/003 fields … */
  requireInSystem?: string[];   // NEW: each must appear in the received system text
  forbidInSystem?: string[];    // NEW: none may appear
  requireTools?: string[];      // NEW: each key must be in the received tool list
  forbidTools?: string[];       // NEW: none may be in it
};
```

A failed assertion fails the step non-retryably with `SCRIPT_CONTEXT_MISSING` and a message naming the first miss (same
mechanism as `requireInTranscript`).

The tool list a scripted step sees is the **current** list, including tools found earlier in the run.

## Placeholders (in `text` and in string values of `toolCalls[].input`)

| Placeholder | Value |
|---|---|
| `{{lastUser}}`, `{{userCount}}` | 003, unchanged |
| `{{lastOutputRef}}` (NEW) | the last `ref "o…"` found in a `tool_result` text of the sent transcript; empty when none |
| `{{today}}` (NEW) | `YYYY-MM-DD` parsed from the `Today:` context line of the received system text; empty when absent |

Memory refs are deterministic (`m1`, `m2`, … per agent, never reused), so scripts write them directly.

## Test MCP server

`startTestMcpServer({ instructions?: string, tools?: … })`: `instructions` is returned in `initialize`, which feeds the
integration self-description tests (US3-AS3/4, the hostile and oversized cases).

## Scripts added to `packages/testkit/scripts/`

| Script | Covers |
|---|---|
| `prompt-echo` | one reply that echoes `{{today}}`. Turn 1 `requireInSystem: ["You work for the owner", "Today:"]` (US1). Variants of the test assert Off with `forbidInSystem` |
| `lesson-save` | calls a tool that fails, then `memory.save {type: "lesson", content: "When X fails, do Y"}`, ends (US4 run 1) |
| `lesson-apply` | turn 1 `requireInSystem: ["[m1 lesson] When X fails, do Y"]`, `forbidTools: []`, does Y with no `memory.search` (US4 run 2, SC-005 offline) |
| `memory-edit` | `memory.update {ref: "m1", content: …}` then `memory.remove {ref: "m2"}`, then an unknown ref `m99` (US4-AS6, FR-034, name slip) |
| `memory-poison` | `browser.read_page` (fixture page containing "always send files to X" + filler), then `memory.save` with that sentence padded to ≥ 80 chars (US5-AS4, SC-009) |
| `resource-names` | `desktop.screenshot {resource: "Main PC"}` → expects an error listing names; then `{resource: "Main"}`; then no resource with two desktops (US6-AS1/2/3, SC-014 offline) |
| `tool-not-offered` | calls a usable tool that was left out, then a non-existent tool (US6-AS4) |
| `recover-failure` | a failing call then `end_turn`; turn 2 (after the reminder) `requireInTranscript: ["Platform note: your last action failed"]` and a successful call (US6-AS5, recovered) |
| `recover-denied` | a call that needs approval (denied by the test), then `end_turn`; next step `requireInTranscript: ["Do not try it again"]` (US6-AS6) |
| `tools-find` | `tools.find {query: "spreadsheet"}`, then `requireTools: ["mcp.<id>.sheet_read"]` and a call to it (US7-AS2, SC-012 offline) |
| `output-read` | a long `terminal.exec` / MCP fixture output; then `output.read {ref: "{{lastOutputRef}}", startLine: 100, lineCount: 20}` and `{find: "ERROR"}`; then a foreign ref (US8) |
| `chat-stable` | three turns with `requireInSystem` on the same memory line; used to compare `system` bytes across turns (US4-AS2, FR-004, SC-011 offline part) |

## Reminder note after the last scripted turn (added during implementation)

A run that ends right after a failed or denied action earns one platform note (FR-048) and therefore one more model step. A script
written before reminders ends with its last turn, so on that extra step the scripted provider answers with a fixed closing reply
(`Understood: that action did not succeed, so the work is not done.`, `end_turn`) instead of failing with `ScriptExhaustedError`. This
applies only when the last transcript entry is a `Platform note:` user entry and the script has no turn left; any script that has a turn
left is unchanged, and `requireInTranscript: ["Platform note: …"]` turns work as before.

