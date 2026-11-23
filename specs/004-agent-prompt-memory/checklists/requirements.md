# Specification Quality Checklist: Agent Base Prompt, Resource Awareness, Learning Memory and Lean Context

**Purpose**: Validate specification completeness and quality before proceeding to planning
**Created**: 2026-11-23
**Feature**: [spec.md](../spec.md)

## Content Quality

- [x] No implementation details (languages, frameworks, APIs)
- [x] Focused on user value and business needs
- [x] Written for non-technical stakeholders
- [x] All mandatory sections completed

## Requirement Completeness

- [x] No [NEEDS CLARIFICATION] markers remain
- [x] Requirements are testable and unambiguous
- [x] Success criteria are measurable
- [x] Success criteria are technology-agnostic (no implementation details)
- [x] All acceptance scenarios are defined
- [x] Edge cases are identified
- [x] Scope is clearly bounded
- [x] Dependencies and assumptions identified

## Feature Readiness

- [x] All functional requirements have clear acceptance criteria
- [x] User scenarios cover primary flows
- [x] Feature meets measurable outcomes defined in Success Criteria
- [x] No implementation details leak into specification

## Notes

- Revision 1, iteration 1: "about 600 tokens" (FR-008, SC-007, Assumptions) was not testable; tightened to "at most 600 tokens,
  as estimated by the platform".
- Revision 2 (owner request, same day): added US6 recovery aids, US7 tool list, US8 tool outputs, US9 quality counters, and
  folded into US1/US2/US4/US5 the context line and owner profile, the side-by-side Test, conversation-turn stability, Teach this
  and memory upkeep. 41 → 64 FRs, 10 → 16 SCs. Iteration 1 of rev 2 found unbounded "bounded length/count" wording (FR-024,
  FR-025, FR-046, FR-051) and "long period" (FR-043); fixed with concrete initial values in Assumptions. All items pass.
- Domain terms kept on purpose because they are product concepts the owner uses, not implementation choices: "MCP
  integration", "tokens", "context window", "scripted provider" (the project's offline test provider, required by the
  constitution's testing principle).
- No [NEEDS CLARIFICATION] markers: open choices were resolved with documented defaults in Assumptions. Candidates for
  `/speckit-clarify`: lesson review default (off), reminders default (on), budgets and limits, verbatim-quarantine threshold
  (80 characters), memory upkeep values (200 items, 60/90 days), success thresholds (SC-001..SC-005, SC-011..SC-014), and the
  story priority order (US6–US8 are cheap and independent and could move ahead of memory).
- Grounding facts from the current code (2026-11-23): saved memory is loaded with each run but not placed in the prompt; MCP
  server self-description instructions are not stored; memory items have no type or status and cannot be changed by the
  agent; every usable tool is sent with full schema (25 built-in + all MCP tools); tool results reach the model at up to 32 KB
  with the full output stored but unreadable by the agent; the out-of-scope resource error does not list valid names.
