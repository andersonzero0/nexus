<!--
SYNC IMPACT REPORT (temporary — remove before committing)
=========================================================
Version change: (unversioned template) → 1.0.0
Bump rationale: Initial ratification. Every template placeholder replaced with
project-specific governance; no prior versioned constitution existed.

Modified principles (template placeholder → new title):
  - [PRINCIPLE_1_NAME] → I. Security First (NON-NEGOTIABLE)
  - [PRINCIPLE_2_NAME] → II. Agent Independence
  - [PRINCIPLE_3_NAME] → III. Clear Separation of Responsibilities
  - [PRINCIPLE_4_NAME] → IV. Modular and Extensible Architecture
  - [PRINCIPLE_5_NAME] → V. Type Safety and Code Quality
Added principles (template defined 5; project defines 10):
  - VI. Reliability and Durable Execution
  - VII. Observability and Transparency
  - VIII. Human Control and Permission Management (NON-NEGOTIABLE)
  - IX. Frontend Experience
  - X. Testing and Verification
Added sections:
  - Project Overview and Product Vision
  - Architectural Decisions and Technology Direction ([SECTION_2_NAME])
  - Development Workflow and Philosophy ([SECTION_3_NAME])
  - Frontend Design System and AI-Assisted UI Development
  - Governance (filled: amendment procedure, versioning policy, compliance review)
Removed sections: none

Templates reviewed (not modified — read constitution at runtime):
  - .specify/templates/plan-template.md ("Constitution Check" gate) ✅ compatible
  - .specify/templates/spec-template.md ✅ compatible
  - .specify/templates/tasks-template.md ✅ compatible
  - .specify/templates/checklist-template.md ✅ compatible

Deferred TODOs: none. Ratification date set to first adoption (2026-11-16).
-->

# NEXUS Constitution

## Project Overview and Product Vision

NEXUS is a local-first AI Agent Operating System for creating, managing, orchestrating, and
monitoring autonomous AI agents that interact with multiple computing environments and external
resources.

The platform provides a centralized control plane where users create independent AI agents,
configure their capabilities, assign permissions, and authorize access to resources such as
isolated Docker environments, the user's physical machine, browsers, terminals, APIs, and external
integrations. Agents are independent entities: they are not bound to a specific container, machine,
or environment, and an agent MAY access multiple resources when it holds the appropriate
permissions.

NEXUS provides real-time observability so users can monitor agent executions, inspect events and
tool calls, and visualize the screens and interactions performed by agents.

**Vision**: a unified operating environment for AI agents, where users create autonomous digital
workers, grant them controlled access to computing resources, observe their actions in real time,
and manage their entire lifecycle from a single platform — balancing autonomy with security,
flexibility with control, and powerful capabilities with a transparent user experience.

Priorities, in order of precedence when they conflict: security, reliability, separation of
responsibilities, modularity and extensibility, user experience.

## Core Principles

### I. Security First (NON-NEGOTIABLE)

Security is a foundational requirement, not an optional feature.

- Every agent and resource MUST operate under the principle of least privilege.
- Agents MUST NOT be granted unrestricted access to the host machine.
- All resource access MUST be explicitly authorized and governed by the permission system; there is
  no implicit or default-allow access path.
- Execution environments MUST be isolated, with filesystem, network, and process access restricted
  to what the granted permissions require.
- The Docker socket MUST NOT be exposed, directly or indirectly, to agents or agent-controlled
  environments.
- Sensitive or potentially destructive operations MUST require human approval when policy
  configures it.
- External tool inputs, agent outputs, and MCP integrations MUST be treated as untrusted data and
  validated or sanitized before use.
- Security-sensitive operations (permission grants/revocations, approvals, host access, resource
  access, credential use) MUST produce auditable, persisted records.

**Rationale**: NEXUS gives autonomous software access to real machines and user data. A single
over-privileged path compromises the host; security therefore cannot be retrofitted.

### II. Agent Independence

Agents MUST exist independently of the environments and resources they use.

- An agent MUST own its identity, configuration, model, instructions, context, memory, tools, and
  permissions.
- An agent MUST be able to access multiple resources within a single execution.
- Resources MUST be reusable and shareable among authorized agents.
- Agent lifecycle management MUST be independent of environment lifecycle management.
- Changing or replacing an environment MUST NOT require recreating the agent.

**Rationale**: Coupling agents to containers or machines makes them disposable and non-portable;
independence lets users evolve infrastructure without losing agent identity or history.

### III. Clear Separation of Responsibilities

The architecture MUST maintain strict boundaries between components:

- **Frontend**: user interface, configuration, monitoring, and interaction.
- **Control Plane**: agent management, resource registry, permissions, orchestration, and execution
  coordination.
- **Agent Runtime**: executes agent reasoning cycles, manages tool calls, and coordinates execution
  steps.
- **Environment Runtime**: creates and manages isolated execution environments.
- **Resource Adapters**: provide standardized access to each resource type.
- **Host Bridge**: safely exposes explicitly authorized host capabilities, and nothing more.
- **Observability**: collects, correlates, and exposes execution events and visual streams.

No component MAY take on functionality that belongs to another layer. In particular, permission
enforcement belongs to the Control Plane (and the enforcement points it governs), never to the Agent
Runtime's reasoning.

**Rationale**: Clear ownership keeps security enforcement auditable, makes components replaceable,
and prevents the agent runtime from becoming an unbounded, privileged monolith.

### IV. Modular and Extensible Architecture

NEXUS MUST support new capabilities without significant changes to existing components.

- Modules MUST have clearly defined boundaries and communicate through interfaces and contracts
  rather than direct dependencies on infrastructure implementations.
- New resource types, execution adapters, tools, and agent capabilities MUST be addable through
  well-defined extension points.
- External integrations MUST be isolated behind adapters.
- Code MUST NOT couple unnecessarily to a specific AI provider, model, agent framework, or
  infrastructure implementation.

**Rationale**: The agent ecosystem changes fast; contracts and adapters let NEXUS swap providers,
frameworks, and runtimes without rewriting the core.

### V. Type Safety and Code Quality

- TypeScript MUST be the primary development language, compiled with `strict` settings enabled.
- `any` and unsafe type assertions MUST NOT be used unless justified inline with a comment
  explaining why.
- Every system boundary (HTTP, WebSocket, queue messages, adapter I/O, MCP, persisted JSON) MUST be
  guarded by explicit contracts and runtime schema validation.
- Naming conventions and project structure MUST be consistent across packages.
- Code SHOULD favor readability, maintainability, and testability over cleverness; unnecessary
  abstractions and premature optimization MUST be avoided.

**Rationale**: Untyped or unvalidated boundaries are where agent-produced data turns into bugs and
vulnerabilities; strict types and schemas catch both early.

### VI. Reliability and Durable Execution

Agent executions MUST be observable, recoverable, and controllable.

- Execution state MUST be persisted and MUST NOT depend exclusively on in-memory process state.
- The execution lifecycle MUST support at least these states: `queued`, `initializing`, `running`,
  `waiting_for_approval`, `paused`, `completed`, `failed`, `cancelled`.
- Executions MUST support cancellation, pause, resume, and controlled retry where applicable.
- Execution steps, tool invocations, approvals, and relevant events MUST be persisted.
- Timeouts, failures, retries, and unexpected disconnections MUST be handled explicitly; silent
  failure is a defect.
- Asynchronous operations SHOULD be idempotent wherever possible.
- Real-time channels MUST NOT be the only source of execution history.

**Rationale**: Agent runs are long, costly, and side-effecting. A process restart or dropped socket
must not lose work, duplicate side effects, or leave users unable to see what happened.

### VII. Observability and Transparency

Users MUST be able to understand what agents are doing and why.

- Execution events MUST be recorded as structured data.
- Agent activity, tool invocations, resource access, errors, and state transitions MUST be tracked.
- Real-time updates MUST be delivered through WebSocket connections.
- Visual monitoring of desktops and browser sessions MUST be supported.
- Visual activity MUST be correlatable with execution events and tool calls.
- Historical execution records MUST remain available after disconnections.
- Recorded information MUST be sufficient to debug failures and investigate unexpected behavior.

**Rationale**: Autonomy without visibility is unaccountable. Transparency is what makes delegating
work to agents safe and debuggable.

### VIII. Human Control and Permission Management (NON-NEGOTIABLE)

Autonomy MUST never mean the absence of user control.

- Users MUST be able to define what each agent can access.
- Permissions MUST be scoped to specific resources and capabilities.
- Approval requirements for sensitive actions MUST be configurable.
- Users MUST be able to revoke permissions and stop executions at any time, with effect on
  in-flight executions.
- The system MUST model an agent *requesting* an action separately from the platform *authorizing*
  it.
- Permission decisions MUST be enforced by the platform and MUST NOT rely on the agent's own
  reasoning or self-restraint.

**Rationale**: Language models can be wrong or manipulated (e.g., prompt injection). Only
platform-side enforcement provides a guarantee the user can trust.

### IX. Frontend Experience

The frontend MUST provide a modern, responsive, cohesive management experience.

- The frontend MUST use React and TypeScript with Vite.
- Code SHOULD use reusable components and feature-oriented organization.
- The UI MUST provide clear interfaces for managing agents, environments, resources, permissions,
  and executions.
- Real-time monitoring MUST be a first-class feature, not an afterthought.
- The UI SHOULD prioritize usability, clarity, and actionable feedback.
- Frontend code MUST NOT contain backend execution logic or authoritative permission decisions.
- The frontend MUST communicate with the backend only through well-defined REST APIs and WebSocket
  events.

**Rationale**: The UI is the user's control surface over autonomous agents; it must be clear and
trustworthy while leaving authority with the backend.

### X. Testing and Verification

All critical functionality MUST be verifiable through automated tests.

- Business logic and domain rules MUST have unit tests.
- Interactions between modules and infrastructure MUST have integration tests.
- Critical user workflows MUST have end-to-end tests.
- Permissions, isolation, execution lifecycle, and resource access MUST receive the highest test
  priority.
- A feature MUST NOT be considered complete because it works on the happy path; failure scenarios
  and unauthorized access attempts MUST be tested.

**Rationale**: Security and lifecycle guarantees are only as real as the tests that prove them,
especially the negative cases.

## Architectural Decisions and Technology Direction

Initial technology direction:

| Concern | Choice |
|---|---|
| Frontend | React, TypeScript, Vite |
| Backend Control Plane | NestJS, TypeScript |
| Agent Runtime | Separate service, initially Mastra |
| Database | PostgreSQL |
| Queue / async coordination | Redis, BullMQ |
| Environment management | Docker Engine API |
| Desktop streaming | Selkies |
| Browser automation | Playwright |
| Computer interaction | OpenDesk or an equivalent adapter |
| Tool integrations | Model Context Protocol (MCP) |
| Observability | OpenTelemetry, Langfuse |
| Object storage | S3-compatible; MinIO initially |

These are initial choices, not permanent constraints. Any replacement MUST preserve the Core
Principles and existing contracts, and MUST be recorded as an architectural decision record (ADR)
explaining the motivation and migration impact.

## Development Workflow and Philosophy

NEXUS MUST be developed incrementally, establishing a functional, verifiable foundation before
adding complexity.

- Work SHOULD prioritize a working vertical slice over many disconnected modules.
- Infrastructure not required by the current milestone MUST NOT be built.
- The system MUST remain runnable and testable throughout development.
- Important architectural decisions MUST be documented (ADRs).
- Established, maintained open-source solutions SHOULD be preferred when they provide a clear
  advantage.
- Licenses and maintenance status MUST be verified before adopting any external dependency.
- Microservices, distributed infrastructure, or complex abstractions MUST NOT be introduced without
  a concrete technical justification recorded in the plan's Complexity Tracking.

## Frontend Design System and AI-Assisted UI Development

### Approved Design Resources

The following resources are approved for exploration and potential integration. None is a
mandatory dependency; adoption MUST be justified by technical compatibility, licensing,
accessibility, performance, and actual product requirements.

- **HeroUI** (https://heroui.com/): primary candidate for the React component system and the
  foundation for accessible, reusable interface components. Its documentation, component registry,
  MCP server, and AI skills SHOULD be explored.
- **Amicro** (https://amicro.dev/): reference for micro-interactions, transitions, animated
  components, and visual feedback; use selectively.
- **Piixpal** (https://piixpal.dvkk.dev/): reference for pixel-art elements, interactive
  characters, sprites, and playful details; use only where they strengthen the product identity.
- **Stick It Up** (https://stickitupx.com/): reference and optional library for decorative SVG
  stickers; use selectively for empty states, onboarding, and illustrations.

### AI Tooling and Documentation Discovery

AI coding agents working on the NEXUS frontend MUST, before implementing UI components or complex
visual interactions:

1. Inspect the resource's official website and documentation.
2. Search for official MCP servers, agent skills, component registries, CLI integrations, and
   AI-specific documentation.
3. Check for `SKILL.md`, `AGENTS.md`, `llms.txt`, `llms-full.txt`, or equivalent AI-oriented docs.
4. Prefer official integrations maintained by the respective project.
5. Verify compatibility with the current environment, React version, TypeScript configuration, and
   frontend architecture.
6. Install and configure compatible official MCP servers or skills when available and feasible.
7. Fall back to official documentation and source code when no integration exists.
8. Document integrations that could not be installed, with the reason.

Agents MUST NOT assume an MCP server or skill exists; availability MUST be discovered and verified
before installation is attempted.

### Source-of-Truth Requirement

Coding agents MUST NOT rely exclusively on pretrained knowledge for external UI libraries.

- Official documentation or a connected MCP server MUST be consulted before using unfamiliar
  components.
- Component names, props, variants, dependencies, install commands, and usage patterns MUST be
  verified against those sources.
- Component props, imports, hooks, or APIs MUST NOT be invented.
- Official installation procedures and compatible versions MUST be used.
- Component-specific MCP guidance takes precedence over generic model knowledge.
- Documentation MUST be revisited when upgrading dependencies or changing component
  implementations.

### Visual Consistency

- Shared design tokens MUST define colors, typography, spacing, borders, shadows, and radii.
- Interaction patterns MUST be consistent across dashboards, forms, dialogs, navigation, tables,
  and monitoring views.
- Composing and customizing existing components SHOULD be preferred over adding redundant component
  libraries.
- Animations MUST be purposeful, subtle, performant, and MUST respect `prefers-reduced-motion`.
- Accessibility (keyboard navigation, focus management, contrast, semantics) MUST be respected.
- Decorative elements MUST NOT compromise usability or obscure operational information.
- The interface SHOULD read as professional, modern, and technically sophisticated, not as a
  generic AI-dashboard aesthetic.

### Dependency and Integration Governance

- UI libraries and MCP servers MUST NOT be installed indiscriminately; each MUST have an evaluated
  purpose.
- Duplicate component systems and overlapping animation dependencies MUST be avoided.
- Package ownership, official installation source, license, maintenance status, and security
  implications MUST be verified before adoption.
- Installation commands copied from untrusted sources MUST NOT be executed without inspection.
- Adopted dependencies and integrations MUST be recorded in project documentation.
- Optional visual libraries MUST remain removable or replaceable without affecting core
  functionality.

### Implementation Expectations

When implementing a frontend feature, the coding agent SHOULD: understand the feature and its
interaction requirements; search the approved resources for suitable components and patterns;
consult official MCP tools or skills when available; reuse and adapt documented components; follow
the NEXUS design system; validate responsiveness, accessibility, and performance; and report which
resources and integrations were used.

## Governance

- This constitution supersedes all other development practices, guidelines, and conventions for
  NEXUS. Where another document conflicts with it, the constitution prevails.
- **Amendments** MUST be proposed as a change to `.specify/memory/constitution.md` stating the
  motivation, the affected principles or sections, and any migration impact on existing specs,
  plans, or code. Amendments take effect once approved by the project maintainer and merged.
- **Versioning** follows semantic versioning:
  - MAJOR: backward-incompatible removal or redefinition of a principle or governance rule.
  - MINOR: a new principle or section, or materially expanded guidance.
  - PATCH: clarifications, wording, and typo fixes with no semantic change.
- **Compliance review**: every implementation plan MUST pass the plan template's Constitution
  Check gate before research and again after design. Every code review MUST verify compliance with
  the Core Principles, with particular scrutiny on Principles I (Security First) and VIII (Human
  Control).
- **Justified deviations**: any deviation from a MUST rule requires an explicit, written
  justification in the plan's Complexity Tracking section, including the simpler alternative that
  was rejected and why. NON-NEGOTIABLE principles (I and VIII) admit no deviation.
- Runtime development guidance for AI coding agents (e.g., `CLAUDE.md` or `AGENTS.md`, once
  created) MUST stay consistent with this constitution.

**Version**: 1.0.0 | **Ratified**: 2026-11-16 | **Last Amended**: 2026-11-16
