# ADR-0002: Mastra in client-tool mode behind `ReasoningEngine`; NEXUS-owned durable step loop

- **Status**: Accepted (2026-11-16), pending optional Anthropic-only checks (S1 #6, #7)
- **Source**: research R2, Spike S1 (`apps/agent-runtime/spikes/s1-mastra/RESULT.md`); constitution Principles III, IV, VI

## Context
The constitution requires a separate Agent Runtime and forbids coupling to one provider or framework. Execution
state must be durable and authoritative in PostgreSQL so approvals, pause/resume, cancellation and crash
recovery work; tool authorization must happen only at the control-plane Tool Gateway (ADR-0007).

## Decision
- A NEXUS-owned `StepLoop` drives each execution: claim → model step → request tool calls → gateway → checkpoint
  transcript → repeat. It owns limits, retries (max 3 after the initial request, 1 s → 2 s → 4 s), cancellation and
  checkpoints.
- A `ReasoningEngine` port (stream a step, return *requested* tool calls, abort signal, usage, stop reasons,
  capture hook) isolates the model framework.
- First adapter: **Mastra** (`@mastra/core` 1.x, non-`ee/` only) used in **client-tool mode**: tools are declared
  without `execute`, one step per call (`maxSteps: 1`). No Mastra storage, memory or workflows.
- Fallback adapters behind the same port: direct `@anthropic-ai/sdk` (optional provider) and a direct
  OpenAI-compatible client (local endpoints).
- **Local-first**: the default and the test path are a local OpenAI-compatible endpoint (Ollama) and the scripted
  provider. No paid service or API key is required to build, test or run NEXUS. Anthropic is an optional,
  off-by-default provider kind.

## Evidence (Spike S1, local Ollama `qwen2.5:3b`)
Client-executed tools, loop continuation with NEXUS-fed tool results, abort in 4 ms, per-step usage and raw request
capture all pass. Refusal stop reason and Anthropic-specific options could not be tested without a hosted key and
are deferred to when a key is supplied.

## Consequences
- Mastra resolves (does not throw) on abort; the adapter maps `finishReason: "aborted"` to cancellation.
- Replacing Mastra changes one adapter, not agent, execution or permission behavior.
- If the deferred Anthropic checks fail, only the Anthropic path uses the direct SDK adapter.

## Alternatives rejected
Full Mastra loop with its snapshot store (state split across two stores, needs DB access in the runtime); direct
SDK only (loses the framework's multi-provider model routing for little gain).
