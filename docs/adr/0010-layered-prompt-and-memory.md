# ADR-0010: Layered prompt, learning memory and lean context (spec 004)

- **Status**: Accepted (2026-11-23)
- **Source**: `specs/004-agent-prompt-memory` (research R1–R25, `contracts/`, `data-model.md`); constitution Principles I, II, III, IV, V, VII

## Decision
Small local models (≤ 9B on Ollama) invent names, claim "done" without evidence and drown in tool lists and long outputs. The platform fixes
this around the model, never inside it: it assembles the prompt in layers, keeps a bounded memory the agent can learn into, and sends only
what the run needs.

- **Layered prompt, assembled at the first claim and frozen** (R1). The control plane builds `system` = base rules → context line (`Today:`,
  owner profile) → resource card ("Where you work") → memory notes → the owner's instructions, and stores it, with the tools sent, the
  excerpt budget and the counters, in `run_prompts` (one row per execution). Later claims of the run read the stored row; the runtime has
  no prompt logic. `GET /executions/:id/prompt` shows exactly what the model received.
- **Base versions are platform content in code** (R2). `BASE_PROMPT_VERSIONS` is seeded immutably into `base_prompt_versions` (boot refuses a
  hash mismatch). An agent uses Default (follows the newest version), Custom (an owner copy that never changes under it, with a notice when a
  newer default exists) or Off. Tuning means a new version, never editing v1.
- **Card and names** (R6, R7). Resources are listed by the names the owner gave them; resource tools take `resource` (a name) beside the
  legacy `resourceId`. Integration lines come from the server's own instructions (switchable) and an owner note. Unknown or ambiguous names
  fail with a list of the valid in-scope names, never anything outside the agent's grants.
- **Memory governance** (R9–R12). Items are `lesson`, `fact` or `preference`, addressed by short monotonic refs (`m1`, `m2`, …) a small model
  can copy. Selection is BM25-lite over the item and the request (no model, no embeddings) with a token budget; the layer is framed as data.
  Redaction always applies; a note that repeats ≥ 80 characters of a tool result is quarantined `pending` (verbatim quarantine); lesson review
  is an owner switch; pending items are neither injected nor searchable; every change is audited. A ceiling (default 200) refuses further agent saves.
- **Stable prompt across turns** (R12). A conversation keeps one frame (`conversation_prompt_frames`): the same memory selection and tool
  keys for every turn, so the provider's prefix cache survives. It refreshes only for a stated reason (memory changed or an injected item left,
  tools changed, the date changed, base changed).
- **Tool selection and aids** (R13–R15). An agent over its limits (count 12, tokens 1,500 by default) is sent the owner's pins, then whole
  groups ranked by the request. Platform **aids** (`tools.find`, `output.read`, `resources.list`) are offered per run, never assignable. A tool
  that was not offered is refused with the closest tools that were.
- **Lean outputs** (R16). A text result longer than the run's `excerpt_chars` (⅔ head, ⅓ tail, cut on lines) reaches the model with a marker
  and a ref `o…`; the full redacted text goes to a blob. `output.read` reads a bounded range or the lines with a word, only inside the same
  execution or conversation. The owner's timeline always shows the full output. Runs without `run_prompts` keep the 32 KB rule.
- **Reminder** (R17). When a step ends right after a failed or denied action, the runtime asks the control plane, which re-checks under the
  execution lock and appends one platform note (`platform.reminder` event) at most once per run.
- **Test without a run** (R18). The prompt Test goes through the `prompt-tests` queue and internal routes to the runtime, with a dry-run
  authorizer: it never creates an execution, a tool call or an approval.
- **Quality aggregates** (R19). Counters live in `run_prompts`; a terminal hook folds each run once into `agent_quality_daily` (agent, owner-zone
  day, base mode and version, model). Owner labels adjust the same row. Aggregates hold no content and no FK to executions, so retention keeps them.

## Consequences
- The prompt of every run is reproducible and visible (Principle VII); changes apply from the next run, and open conversations keep their frame.
- Assembly is pure and cheap: p95 ≈ 9 ms with 200 memory items and 60 tools (budget 50 ms); a plain reply still has ~0.1 s platform overhead.
- Small models still err. The measurement is the opt-in reference set (`pnpm eval:reference`); a miss is answered with a new base version.
- Owner-typed text is redacted by shape (vendor-shaped keys); exact registered secrets are redacted on the agent path, while a run holds them.

## Alternatives rejected
A prompt built in the runtime (a second assembly path, no record); a model-written memory summary (lossy, a second model call); embeddings
for relevance (a dependency and a model); editing base v1 in place (no reproducibility); excerpting by byte cap alone (ignores small windows);
a legacy-mode switch for the measurement (the comparison is counterfactual on the same runs). Details: `specs/004-agent-prompt-memory/research.md`.
