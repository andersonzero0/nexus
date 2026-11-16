# Spike S1 — Mastra as a client-tool-mode reasoning engine (research R21)

- **Date**: 2026-11-16
- **Stack**: `@mastra/core` 1.83.0 (non-`ee/` only), Ollama (local, free) with `qwen2.5:3b` through Mastra's OpenAI-compatible model config `{ providerId, modelId, url, apiKey }`. No hosted/paid model was used.
- **Run**: `pnpm --filter @nexus/agent-runtime spike:s1` (requires `ollama pull qwen2.5:3b`)

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Client-executed tools (tool declared **without** `execute`) | PASS | Model's call returned to the caller, not run: `{"expression":"0.17 * 2340"}`, `finishReason=tool-calls` |
| 2 | NEXUS-owned loop continuation (feed `tool-call` + `tool-result` messages back) | PASS | Final text `17% of 2340 is 397.8.` |
| 3 | Abort mid-request | PASS | `AbortSignal` aborted at 300 ms; call stopped 4 ms later, `finishReason=aborted`. Mastra **resolves** with a partial result instead of throwing, so the StepLoop must check `finishReason`/`signal.aborted` |
| 4 | Per-step usage | PASS | `usage.inputTokens/outputTokens/totalTokens` plus `cachedInputTokens` and the raw provider usage |
| 5 | Raw request capture | PASS | `onStepFinish(step).request.body` is observable (redaction happens in NEXUS before persisting, T111) |
| 6 | Refusal stop reason | SKIPPED | Needs a hosted model that refuses. Not testable in local-only mode |
| 7 | Anthropic options (adaptive thinking, effort, server-side fallbacks) | SKIPPED | Anthropic is an optional, off-by-default provider. Verify when a key is supplied |

## Decision

Mastra **passes** every check that can be run without a paid provider, so it stays the first `ReasoningEngine`
adapter (T106) in client-tool mode only. The direct-SDK adapters (T107 Anthropic, T108 OpenAI-compatible) stay
as fallbacks behind the same port.

Checks 6 and 7 are **not failures**; they are deferred and apply only to the optional Anthropic provider. If they
fail once a key exists, only the Anthropic path falls back to the direct SDK (T107). Local/OpenAI-compatible and
scripted providers are unaffected.

## Notes for T106 / T110

- A tool without `execute` is the supported way to stop Mastra from running tools. Use `maxSteps: 1` per call so
  NEXUS (not Mastra) owns the loop, limits, retries and checkpoints.
- Treat a resolved result with `finishReason === "aborted"` as cancellation.
- Model config for local endpoints: `{ providerId: "ollama", modelId, url: "http://127.0.0.1:11434/v1", apiKey: "ollama" }`.
- Small local models do emit valid tool calls, but arguments can be sloppy; the gateway's JSON-Schema validation
  (runtime-gateway §4 step 5) is what keeps this safe.
