# Feature Specification: NEXUS Agent Operating System — Core Platform

**Feature Branch**: `001-nexus-agent-os` (spec directory; no git branch created — work currently on `master`)

**Created**: 2026-11-16

**Status**: Draft

**Input**: User description: "NEXUS — Product Specification: a local-first AI Agent Operating System that allows users to create, configure, manage, orchestrate, and monitor autonomous AI agents capable of interacting with multiple computing environments and external resources. [...] The most important product acceptance scenario is: a user creates an agent, configures its model and instructions, provisions a Linux desktop environment, registers its browser and desktop capabilities as resources, explicitly grants the agent access to those resources, submits a task, and observes the agent performing the task through the NEXUS Live Monitor." (full product brief supplied with the `/speckit-specify` command, sections 1–10: overview, vision, users, domain concepts, functional requirements 5.1–5.13, UX, non-functional requirements, initial scope, out-of-scope, acceptance philosophy)

## Clarifications

### Session 2026-11-16

- Q: Should every authorized resource operation and every provider-credential use or decryption create a persisted audit record? → A: Yes; record both in `audit_records`, in addition to execution events and existing security-action audits.
- Q: Should SC-006 and SC-011 be considered complete only after Stories 8–9, with explicitly named partial gates in M1/M2? → A: Yes; M1/M2 validate scoped subsets, and the full criteria close after M3.
- Q: Should SC-001–SC-003 use exactly 10 first-time users in individual sessions on the reference environment, with per-user time and accuracy recorded? → A: Yes; use that fixed usability protocol.
- Q: Should provider extensibility use a shared provider contract and registry, with Anthropic and OpenAI-compatible adapters initially plus a third fake provider contract test? → A: Yes; provider additions must not change agent, execution, or permission behavior.
- Q: Should SC-005 use a fixed reference profile of loopback, 1280×720, balanced quality, one active visual session, and no network proxy? → A: Yes; use that reproducible profile.
- Q: What retry bound applies to provider outages, rate limits, and unavailable models? → A: Allow at most 3 retries after the initial request, with exponential delays of 1 s, 2 s, and 4 s (capped at 5 s); expose each retry in the timeline and fail plainly after the third retry.

## User Scenarios & Testing *(mandatory)*

The stories below are ordered by importance. Stories 1–3 together form the core vertical slice described in the brief's acceptance scenario; each is still independently testable and demonstrable on its own. Stories 4–7 complete the first release. Stories 8–9 extend the platform with host access and external integrations once the core slice is reliable.

### User Story 1 - Create an agent and run a task with live, structured progress (Priority: P1)

The user creates an agent, gives it a name, description, and instructions, chooses an AI provider and model (after entering the provider's credentials once), and submits a task to it. While the task runs, the user watches a live timeline that shows exactly what the agent is doing — thinking, requesting a tool, executing an operation, waiting, or finished — and finally sees the result. The user can cancel the run at any time. This story uses only tools that need no external resource, so it works before any environment exists.

**Why this priority**: Without agents and executions there is no product. This is the smallest slice that proves the platform can create a controllable digital worker and make its behavior observable.

**Independent Test**: Configure a provider, create an agent with only resource-free tools, submit a task, and verify the live timeline shows each step and the final result, that a cancel request stops the run, and that the run appears in history afterward.

**Acceptance Scenarios**:

1. **Given** no agents exist, **When** the user creates an agent with a name, instructions, and a selected provider and model, **Then** the agent appears in the agent list with a unique identity and an "enabled" status.
2. **Given** an enabled, fully configured agent, **When** the user submits a task description, **Then** a new execution is created, moves through `queued` → `initializing` → `running`, and each transition appears in the live timeline as it happens.
3. **Given** a running execution, **When** the agent requests a tool and the platform executes it, **Then** the timeline shows the request and the confirmed result as separate entries, and the result is never shown as successful before the platform confirms it.
4. **Given** a running execution, **When** the user cancels it, **Then** no new agent actions start after the cancellation is confirmed and the execution ends in the `cancelled` state.
5. **Given** an agent whose provider credentials are missing or whose selected model is unavailable, **When** the user submits a task, **Then** the submission is rejected before an execution starts, with a message naming the missing or unavailable item.
6. **Given** a completed execution, **When** the user opens it, **Then** the task, final result, timestamps, duration, and every step are shown.

---

### User Story 2 - Provision a desktop environment and watch the agent work in it (Priority: P1)

The user creates an isolated Linux desktop environment from a supported template. The environment exposes its desktop session and browser as resources in the resource registry. The user grants an agent access to those resources, submits a task (for example, "find the release notes for project X and summarize them"), and watches the agent navigate the browser in the Live Monitor. The visual view and the event timeline are linked: selecting a timeline entry shows what the screen looked like when that action happened, and the view indicates which resource the agent is currently using.

**Why this priority**: Visual observation of an agent acting in a real computing environment is the core differentiator of NEXUS and the centerpiece of the brief's acceptance scenario.

**Independent Test**: Provision a desktop environment, confirm its desktop and browser resources appear in the registry, grant an agent access, submit a browsing task, and verify the Live Monitor shows the live screen, the active resource, and timeline entries that link to the corresponding visual moments.

**Acceptance Scenarios**:

1. **Given** a supported desktop template, **When** the user creates and starts an environment from it, **Then** the environment reaches a "running" status and its desktop and browser resources appear in the registry with status "available".
2. **Given** an agent with granted access to the environment's browser and desktop, **When** the user submits a task, **Then** the Live Monitor shows a live view of the desktop session, labels the resource currently in use, and streams timeline events alongside it.
3. **Given** an execution in progress, **When** the user selects a browser action in the timeline (e.g., "navigate to URL"), **Then** the monitor shows the visual state captured for that action.
4. **Given** live streaming is unavailable for a resource, **When** the agent acts on it, **Then** the monitor shows captured screenshots instead and states that live view is unavailable.
5. **Given** an execution that used no visual resources, **When** the user opens it in the Live Monitor, **Then** the monitor shows the full structured timeline without an empty or broken visual pane.
6. **Given** a running environment that no execution is using and no user is viewing, **Then** the platform does not keep a live visual stream running for it.

---

### User Story 3 - Control exactly what each agent can access (Priority: P1)

The user grants an agent access to specific resources and, within each resource, specific capabilities (for example, browser navigation but not file downloads; filesystem read but not write). The user can see, from either side, which agents can use a resource and which resources an agent can use. Revoking a permission takes effect immediately, including on executions already running. Any operation an agent attempts without permission is rejected and recorded, and nothing the agent does can expand its own permissions.

**Why this priority**: Permission enforcement is non-negotiable (constitution Principles I and VIII). Stories 1 and 2 cannot be safely released without it.

**Independent Test**: Grant an agent read-only access to a resource, have it attempt a write, and verify the attempt is rejected and recorded; revoke a grant during a running execution and verify the next use of that resource is rejected.

**Acceptance Scenarios**:

1. **Given** an agent with no grant on a resource, **When** the agent attempts an operation on that resource, **Then** the platform rejects it, the execution timeline shows the rejection with the reason, and an audit record is created.
2. **Given** an agent granted only read capability on a resource, **When** the agent attempts a write operation, **Then** the operation is rejected.
3. **Given** a running execution using a granted resource, **When** the user revokes the grant, **Then** the next operation on that resource in that execution is rejected and the revocation is visible in the timeline.
4. **Given** any execution, **When** the agent requests to change permissions, approval policies, or its own configuration, **Then** the request is rejected regardless of the agent's reasoning or the content it was given.
5. **Given** a resource, **When** the user opens its details, **Then** every agent with access and the capabilities each holds are listed.
6. **Given** an agent, **When** the user opens its configuration, **Then** its tools, authorized resources, and the capabilities granted on each are shown together.

---

### User Story 4 - Approve or reject sensitive operations (Priority: P2)

The user configures which operations require approval (by resource and by capability). When an agent requests such an operation, the execution pauses in a clearly visible "waiting for approval" state and the request appears in the Live Monitor and on the dashboard. The user sees which agent asked, which resource is affected, the exact operation and parameters, and approves or rejects it. The agent continues on approval or receives the rejection and adapts or stops.

**Why this priority**: Human approval is required by the acceptance scenario and is the primary safety valve for autonomous actions; it builds on Stories 1–3.

**Independent Test**: Configure an approval requirement on a capability, run a task that uses it, verify the execution enters `waiting_for_approval`, approve once and reject once, and verify both outcomes are reflected in the execution and history.

**Acceptance Scenarios**:

1. **Given** an approval policy on a capability, **When** an agent requests an operation using it, **Then** the operation is not executed, the execution enters `waiting_for_approval`, and a pending approval with agent, resource, operation, and parameters is shown.
2. **Given** a pending approval, **When** the user approves it, **Then** the operation executes, its confirmed result appears in the timeline, and the execution returns to `running`.
3. **Given** a pending approval, **When** the user rejects it, **Then** the operation is not executed, the agent is informed of the rejection, and the decision is recorded.
4. **Given** a pending approval, **When** the platform restarts before a decision, **Then** the request is still pending after restart and the operation has not been executed.
5. **Given** a pending approval with sensitive parameter values (e.g., credentials), **When** it is displayed, **Then** sensitive values are masked.

---

### User Story 5 - Manage environment lifecycle independently of agents (Priority: P2)

The user creates, starts, stops, restarts, and deletes environments, sets basic parameters (name, template, allotted CPU and memory, display resolution for desktop templates), inspects status, utilization, and logs, and sees which resources each environment exposes. Stopping or deleting an environment never deletes agents or their configuration.

**Why this priority**: Required to operate Story 2 day to day; the brief requires environment and agent lifecycles to be distinct.

**Independent Test**: Create an environment, stop it, and verify its resources become "unavailable" while agents and grants remain; restart it and verify resources return to "available"; delete it and verify agents still exist.

**Acceptance Scenarios**:

1. **Given** a running environment, **When** the user stops it, **Then** its resources show "unavailable", existing grants are retained, and agents remain unchanged.
2. **Given** an environment in use by a running execution, **When** the user tries to stop or delete it, **Then** the user is warned which executions are affected and must confirm; affected executions are informed that the resource became unavailable.
3. **Given** a running environment, **When** the user opens it, **Then** status, runtime-reported CPU/memory utilization or an explicit `unavailable` state, recent logs, and exposed resources are shown.
4. **Given** an environment, **When** the user deletes it, **Then** its resources and the grants on them are removed, the user is told which agents lost access, and the agents themselves remain.
5. **Given** environment provisioning fails (e.g., template unavailable, insufficient system resources), **When** the user creates an environment, **Then** the environment shows a "failed" status with the reason and no partial resources are registered.

---

### User Story 6 - Inspect execution history and diagnose failures (Priority: P2)

The user browses past executions, filters by agent, status, and date, and opens any execution to see its task, status (completed, failed, cancelled, interrupted), duration, timestamps, steps, tool calls with durations and results, resource interactions, approval decisions, errors and retries, token usage and estimated cost where available, and captured visuals. The user controls how long history and captured artifacts are kept and can delete them.

**Why this priority**: History and diagnostics turn agent runs into something trustworthy and debuggable; required by the acceptance scenario's final step.

**Independent Test**: Run executions that complete, fail, and get cancelled; verify each appears with the correct status and full detail, survives a platform restart, and can be deleted by the user.

**Acceptance Scenarios**:

1. **Given** executions with different outcomes, **When** the user opens history, **Then** each shows agent, task, status, start/end timestamps, and duration, and can be filtered by agent, status, and date range.
2. **Given** a failed execution, **When** the user opens it, **Then** the failing step, error details, and any retries are identifiable without reading raw logs.
3. **Given** an execution that was running when the platform stopped unexpectedly, **When** the platform restarts, **Then** the execution is shown as `interrupted` (or resumed, when supported) with all events recorded before the interruption intact.
4. **Given** model request/response capture is enabled, **When** the user inspects a model call, **Then** request, response, token usage, and estimated cost (where available) are shown, with secrets redacted.
5. **Given** a retention policy, **When** an execution's retention period lapses or the user deletes it, **Then** its history and captured artifacts are removed.

---

### User Story 7 - Understand platform state at a glance from the dashboard (Priority: P2)

The user opens NEXUS and immediately sees agents, active and recent executions, environments, registered resources, pending approvals, recent operational events, and key metrics (e.g., executions today, success rate, active environments), with one-step access to the main workflows: create agent, run task, open monitor, review approvals.

**Why this priority**: Central entry point and control surface; valuable but depends on the entities created by Stories 1–6.

**Independent Test**: With agents, environments, executions, and a pending approval present, open the dashboard and verify every summary is accurate and updates live, and that each quick action reaches its workflow in one step.

**Acceptance Scenarios**:

1. **Given** a pending approval exists, **When** the user opens the dashboard, **Then** it is visibly highlighted and opens the approval in one step.
2. **Given** an execution changes state, **When** the dashboard is open, **Then** the change appears without a manual refresh.
3. **Given** a fresh installation with no data, **When** the user opens the dashboard, **Then** each section shows an empty state that explains what it is and how to get started.

---

### User Story 8 - Grant agents controlled access to the user's own machine (Priority: P3)

The user explicitly enables specific capabilities of their physical machine as resources — for example, a terminal limited to approved commands or working directories, specific filesystem folders (read-only or read-write), desktop interaction, or a browser. Nothing on the host is exposed until the user enables it. The user can inspect and revoke each host capability at any time.

**Why this priority**: Part of the product vision and must be supported, but it carries the highest security risk and is not required by the initial vertical slice; it follows once permissions and approvals are proven.

**Independent Test**: Enable a single host folder as read-only, grant it to an agent, verify the agent can read inside it, cannot write to it, and cannot reach any path outside it; revoke the capability and verify access ends.

**Acceptance Scenarios**:

1. **Given** a fresh installation, **When** the user opens the resource registry, **Then** no host capability is listed as available to agents until the user explicitly enables it.
2. **Given** a host folder enabled as a resource, **When** an authorized agent requests a path outside that folder (including via relative paths or links), **Then** the request is rejected and recorded.
3. **Given** host terminal access is enabled, **When** an agent requests a command, **Then** the command runs only if permitted by the configured restrictions, and requires approval by default.
4. **Given** an enabled host capability, **When** the user revokes it, **Then** all agents lose access immediately, including in running executions.

---

### User Story 9 - Connect external tools through MCP integrations (Priority: P3)

The user registers an MCP server, sees the tools it offers, enables or disables individual tools, and chooses which agents may use each. Discovered tools are never usable by any agent until the user grants them. The user can inspect each tool invocation's input and result and can revoke the integration at any time.

**Why this priority**: Extends agent capabilities beyond built-in tools; important for the vision but not needed for the core slice.

**Independent Test**: Register an MCP server, verify its tools are listed but unusable, grant one tool to one agent, verify only that agent can use it, then revoke the integration and verify the tool becomes unusable.

**Acceptance Scenarios**:

1. **Given** a newly registered MCP server, **When** its tools are discovered, **Then** they are listed as "not granted" for all agents.
2. **Given** a tool granted to agent A only, **When** agent B attempts to use it, **Then** the attempt is rejected.
3. **Given** the MCP server becomes unreachable, **When** the user views it, **Then** it shows "disconnected", and agents attempting its tools receive a clear failure rather than hanging.
4. **Given** an MCP tool returns malformed or unexpected output, **When** the result is received, **Then** it is treated as untrusted, validated, and flagged as an error if invalid, without crashing the execution.

---

### Edge Cases

- **Two executions want the same exclusive resource** (e.g., one desktop session): the second waits in `queued` with the reason "waiting for resource" shown, or fails with a clear reason if the user's configured wait limit is exceeded; two agents never drive the same desktop at once.
- **Environment stops or crashes mid-execution**: the resource becomes "unavailable", the agent receives a failure for in-flight operations, and the execution records the event; the execution fails or continues with other resources, never silently.
- **Platform restarts during an execution**: executions are marked `interrupted` (or resumed when durable suspension is supported); operations whose outcome is unknown are flagged as "outcome unknown" and are not automatically re-run if they are not safe to repeat.
- **Provider outage, rate limit, or unavailable model mid-execution**: at most 3 retries after the initial request use exponential delays of 1 s, 2 s, and 4 s (capped at 5 s); each retry is visible in the timeline, and after the third retry the execution fails with the provider error stated plainly.
- **Prompt injection**: content seen by the agent (web pages, files, tool output) instructs it to grant itself access or disable approvals — the platform rejects any such request because agents have no path to change permissions.
- **Execution limits reached** (maximum steps, duration, or spend): the execution stops with a clear "limit reached" reason recorded.
- **User disables an agent while it is running**: new executions are blocked; the user is asked whether to cancel running executions or let them finish.
- **User deletes an agent with history**: running executions must be cancelled first; history is retained with the agent's identity snapshot unless the user also chooses to delete it.
- **User takes control of a desktop in the Live Monitor** (when authorized): agent actions on that resource are held until the user hands control back, and the handover is recorded in the timeline.
- **Live view connection drops**: the monitor shows a reconnecting state, falls back to screenshots, and the structured timeline continues to update; missed events are backfilled from persisted history on reconnect.
- **Approval left unanswered**: the execution stays in `waiting_for_approval`; if the user has configured an approval expiry, an expired request is treated as rejected — never as approved.
- **Revoked credentials**: if a provider credential is deleted or becomes invalid, agents that use it show a "misconfigured" status and cannot start executions.
- **Insufficient machine resources** for a new environment: creation fails with a clear explanation instead of degrading running environments.
- **Unexpected or oversized tool output** (e.g., huge pages, binary data): output is truncated or summarized for display with an indication that truncation occurred.

## Requirements *(mandatory)*

### Functional Requirements

**Agents**

- **FR-001**: Users MUST be able to create, view, edit, enable, disable, and delete agents.
- **FR-002**: Each agent MUST have a unique, stable identity, a name, a description, system instructions, a selected AI provider and model, a memory configuration, assigned tools, resource permissions, an operational status, and an execution history.
- **FR-003**: Agents MUST NOT be bound to any specific environment; an agent MUST be able to use multiple authorized resources within a single execution, and changing or deleting an environment MUST NOT require recreating an agent.
- **FR-004**: Users MUST be able to choose an agent's memory behavior from at least: no memory beyond the current execution, or persistent memory across executions that the user can view and clear.
- **FR-005**: Users MUST be able to set per-agent execution limits: maximum steps, maximum duration, and maximum estimated spend per execution.
- **FR-006**: The agent configuration view MUST present an agent's tools, authorized resources, and granted capabilities together so their relationship is understandable at a glance.

**AI models and providers**

- **FR-007**: Users MUST be able to add, update, and remove AI provider credentials; stored credentials MUST never be displayed back in full, written to logs, or included in execution history.
- **FR-008**: Users MUST be able to select, per agent, any model available from a configured provider; different agents MAY use different providers and models.
- **FR-009**: The platform MUST support adding further providers through the provider extension contract and registry without changes to agent, execution, or permission behavior; the initial release MUST verify this with Anthropic, OpenAI-compatible, and one fake provider adapter.
- **FR-010**: Provider failures, invalid credentials, and unavailable models MUST be reported clearly at configuration time and at execution time.
- **FR-011**: The platform MUST make clear to the user, before first use, which providers send data to external services.

**Executions**

- **FR-012**: Users MUST be able to submit a task description to an agent; the platform MUST validate that the agent is enabled, fully configured, and holds the permissions its tools need before starting an execution, and reject the submission with a specific reason otherwise.
- **FR-013**: Each execution MUST have a unique identity and record its agent, task, current state, steps, tool invocations, resource interactions, events, approval requests, start and end timestamps, errors, and result.
- **FR-014**: Executions MUST follow a defined lifecycle with at least these states: `queued`, `initializing`, `running`, `waiting_for_approval`, `paused`, `completed`, `failed`, `cancelled`, `interrupted`; only valid transitions are permitted and every transition MUST be recorded.
- **FR-015**: Executions MUST run asynchronously; submitting a task MUST return immediately with the execution's identity rather than waiting for completion.
- **FR-016**: Users MUST be able to cancel any non-terminal execution; after cancellation is confirmed, no new agent actions may start.
- **FR-017**: Users MUST be able to pause and resume executions when the underlying execution mechanism supports durable suspension; when it does not, the pause control MUST be unavailable with an explanation.
- **FR-018**: The interface MUST distinguish an agent thinking, requesting a tool, executing an operation, waiting for approval, and completing; an operation MUST NOT be shown as successful until the platform has confirmed its result.
- **FR-019**: Execution state and events MUST be persisted as they occur so that no recorded progress is lost if the platform or the user's connection stops.
- **FR-020**: After an unexpected platform stop, executions that were in progress MUST be marked `interrupted` or resumed; operations that are not safe to repeat MUST NOT be re-executed automatically, and operations with unknown outcome MUST be flagged.
- **FR-021**: Executions MUST stop with a recorded reason when any configured execution limit is reached.

**Environments**

- **FR-022**: Users MUST be able to create isolated environments from supported templates; the first release MUST include at least one Linux desktop template with a browser.
- **FR-023**: Users MUST be able to set basic environment parameters: name, template, allotted CPU and memory, and display resolution for desktop templates.
- **FR-024**: Users MUST be able to start, stop, restart, and delete environments, and view status, runtime-reported CPU/memory utilization or an explicit `unavailable` state when the runtime cannot provide it, logs, and exposed resources.
- **FR-025**: Starting an environment MUST register its exposed resources (e.g., desktop session, browser, terminal, filesystem) in the resource registry automatically; stopping it MUST mark them unavailable while retaining grants; deleting it MUST remove its resources and their grants and tell the user which agents lost access.
- **FR-026**: Stopping or deleting an environment in use by a running execution MUST require user confirmation listing affected executions.
- **FR-027**: Environments MUST be isolated from the host and from each other; agent-controlled environments MUST NOT be able to manage the platform, other environments, or the host's container management.

**Resources and host access**

- **FR-028**: The platform MUST provide a resource registry listing every resource with its type, origin (environment, host, integration), capabilities, availability status (`available`, `unavailable`, `disconnected`, `unauthorized`), and the agents that have access.
- **FR-029**: Resources MUST be independent of agents and reusable by multiple authorized agents.
- **FR-030**: Users MUST be able to register supported resources manually in addition to those registered automatically.
- **FR-031**: No host capability MUST be available to agents unless the user explicitly enables it; enabled host capabilities MUST be scoped (e.g., specific folders, allowed commands or working directories) and MUST NEVER grant unrestricted host access.
- **FR-032**: Host filesystem access MUST be confined to the enabled locations, including protection against escaping them through relative paths or links.
- **FR-033**: Users MUST be able to inspect and revoke any host capability at any time, with immediate effect.

**Permissions**

- **FR-034**: Users MUST be able to grant and revoke access per agent, per resource, and per capability, with read and write distinguished where the capability supports it.
- **FR-035**: Every agent operation on a resource or tool MUST be authorized by the platform at the moment it is attempted; with no explicit grant, the operation MUST be rejected (default deny).
- **FR-036**: Revocations MUST take effect immediately, including for executions already running.
- **FR-037**: Agents MUST have no means to grant, modify, or bypass permissions, approval policies, or their own configuration, regardless of the instructions or content they receive.
- **FR-038**: Every rejected operation MUST be shown in the execution timeline with its reason and recorded in the audit trail.
- **FR-039**: The platform MUST distinguish tools available globally (needing no resource) from tools that require access to a specific resource, and show this distinction in the UI.

**Human approval**

- **FR-040**: Users MUST be able to configure approval requirements per resource and per capability; host-machine write and command capabilities MUST require approval by default.
- **FR-041**: An operation requiring approval MUST NOT be executed until approved; the execution MUST enter `waiting_for_approval` and the request MUST appear in the Live Monitor and on the dashboard.
- **FR-042**: Approval requests MUST show the requesting agent, affected resource, operation, and parameters (with sensitive values masked), and allow approve or reject.
- **FR-043**: Approval decisions MUST be recorded with the decision, the time, and the outcome of the operation, and MUST survive platform restarts; expiry of an unanswered request, if configured, MUST count as rejection.

**Live Monitor**

- **FR-044**: The Live Monitor MUST show, for a running execution, its current state, the live event timeline, tool calls and their results, resource interactions, errors and warnings, and pending approvals.
- **FR-045**: For executions using desktop or browser resources, the Live Monitor MUST show a live visual view, indicate which resource is in use, and show mouse and keyboard activity where the resource supports it.
- **FR-046**: When live view is unavailable, the Live Monitor MUST fall back to captured screenshots and say so.
- **FR-047**: Visual captures and timeline events MUST be correlated so that the user can move from an action to the visual state it produced, and from a visual moment to the action that produced it.
- **FR-048**: Executions without visual resources MUST be fully observable through the structured timeline alone.
- **FR-049**: From the Live Monitor, users MUST be able to stop the execution, inspect details, approve or reject pending operations, resume when supported, and take interactive control of the underlying resource when authorized.
- **FR-050**: Visual streams MUST only run while a resource is in use or being viewed, and users MUST be able to choose one of the defined monitoring quality levels: `low`, `balanced`, or `high`.
- **FR-051**: If the monitor's connection drops, it MUST reconnect automatically and backfill missed events from persisted history.

**History and observability**

- **FR-052**: Users MUST be able to list, filter (by agent, status, date range), and open past executions, with completed, failed, cancelled, and interrupted executions clearly distinguished.
- **FR-053**: Execution details MUST include steps, tool calls with duration and result, resource interactions, approval decisions, errors and retries, state transitions, token usage and estimated cost where available, and the final result.
- **FR-054**: Capture of full model requests and responses MUST be configurable and subject to retention settings; secrets MUST be redacted from everything displayed or stored.
- **FR-055**: Users MUST be able to set retention periods for execution history and captured artifacts, and delete individual executions and their artifacts.
- **FR-056**: Security-sensitive actions — permission grants and revocations, approval decisions, host capability changes, credential changes, credential use or decryption, every authorized resource operation, and rejected operations — MUST produce persisted audit records the user can view.

Secret-handling scope: FR-007 governs provider-credential storage and lifecycle; FR-054 governs model-request/response capture. Both apply the same redaction invariant to UI, logs, execution history, persisted data, and exports.

**Integrations (MCP)**

- **FR-057**: Users MUST be able to register MCP servers, view their discovered tools, enable or disable each tool, grant each tool per agent, and revoke the integration.
- **FR-058**: Discovered tools MUST NOT be usable by any agent until explicitly granted.
- **FR-059**: Data returned by integrations and external tools MUST be treated as untrusted and validated before use.

**Dashboard and experience**

- **FR-060**: The dashboard MUST show agents, active and recent executions, environments, resources, pending approvals, recent operational events, and execution metrics (at least: executions in the last 24 hours, success rate, active executions, running environments), updating live.
- **FR-061**: The dashboard MUST give one-step access to: creating an agent, submitting a task, opening the Live Monitor of an active execution, and reviewing pending approvals.
- **FR-062**: Every view MUST provide explicit loading, empty, error, and success states, and the product MUST present distinct areas for configuration, execution, and monitoring.
- **FR-063**: The interface MUST be operable by keyboard, meet accessible contrast and focus requirements, and adapt to window sizes from a laptop screen to a large monitor.

### Key Entities *(include if feature involves data)*

- **Agent**: An independent digital worker. Identity, name, description, instructions, model selection, memory configuration, execution limits, assigned tools, status (enabled, disabled, misconfigured). Has many Permission Grants and Executions; not tied to any Environment.
- **Provider Credential**: The user's secret for an AI provider. Referenced by agents through their model selection; never exposed after entry.
- **Model Selection**: The provider and model an agent uses, with any model-level settings.
- **Environment**: An isolated computing environment created from an Environment Template. Name, template, parameters (CPU, memory, resolution), status (creating, running, stopped, failed, deleting), utilization, logs. Exposes one or more Resources.
- **Environment Template**: A supported starting point for environments (e.g., Linux desktop with browser), declaring which resources it exposes.
- **Resource**: Something an agent can act on — desktop session, browser, terminal, filesystem location, host capability, MCP server. Type, origin, capabilities, status, access policy. Reusable across agents.
- **Capability**: A named operation family on a resource (e.g., navigate, click/type, read file, write file, run command), with a read/write classification and a sensitivity level.
- **Tool**: An executable action available to agents; either global (no resource needed) or bound to a resource capability. MCP tools carry their integration of origin.
- **Integration (MCP Server)**: An external tool provider. Connection status, discovered tools, per-tool enabled flag.
- **Permission Grant**: Links one agent to one resource (or tool) with a set of allowed capabilities and any restrictions. Created and revoked only by the user.
- **Approval Policy**: Rule stating which capability on which resource requires approval, plus optional expiry.
- **Approval Request**: A pending or decided request: execution, agent, resource, operation, parameters (masked as needed), decision, decision time, outcome.
- **Execution**: One agent working on one task. Identity, agent, task, state, timestamps, limits, result, error. Has many Steps, Tool Invocations, Events, Approval Requests, and Visual Captures.
- **Execution Step / Tool Invocation**: An individual reasoning step or a requested and confirmed operation, with parameters, authorization outcome, duration, result, and status.
- **Execution Event**: A timestamped structured record of anything that happened in an execution (state transition, tool call, resource access, error, approval, retry), used for both live display and history.
- **Visual Capture**: A screenshot or recorded segment of a resource's screen, linked to the events it corresponds to.
- **Audit Record**: Immutable record of a security-sensitive action: who/what, target, action, time, outcome. Authorized resource operations and provider-credential use/decryption are included; records contain redacted details only.
- **Retention Policy**: User settings for how long history, model request/response captures, and visual captures are kept.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In individual usability sessions with exactly 10 first-time users on the reference environment, each user completes the core scenario — create an agent, configure its model, provision a desktop environment, grant access to its browser and desktop, submit a task, and watch it run — in under 15 minutes, excluding one-time template download time; record elapsed time per user.
- **SC-002**: In the same 10-user core-scenario study, at least 9 users correctly identify which timeline action caused a given visual change and which resource the agent is using; record each user's answer.
- **SC-003**: In the same 10-user core-scenario study, at least 9 users correctly identify whether an execution is thinking, requesting a tool, executing, waiting for approval, or finished at each test checkpoint; record each user's answer.
- **SC-004**: Execution events appear in the Live Monitor within 2 seconds of occurring for 95% of events, while running locally on the reference machine.
- **SC-005**: On the reference machine (Linux x86_64, 8+ CPU cores, 16 GB+ RAM), using loopback access, 1280×720 resolution, `balanced` monitoring quality, one active visual session, and no network proxy, the live visual view lags the actual screen by no more than 1 second, and a screenshot fallback appears within 5 seconds when live view is unavailable.
- **SC-006**: 100% of unauthorized operation attempts in the permission test suite — including attempts by an agent to change its own permissions and attempts to reach host paths outside enabled locations — are rejected and produce an audit record.
- **SC-007**: After a permission is revoked, the next attempt to use it is rejected in 100% of tests, with no successful use after revocation is confirmed.
- **SC-008**: After a user cancels an execution, no new agent action starts more than 5 seconds after the cancel request, in 100% of tests.
- **SC-009**: After an unexpected platform restart, 100% of executions and events recorded before the restart remain inspectable, no in-progress execution is left in a misleading "running" state, and no operation marked unsafe to repeat is executed twice.
- **SC-010**: Pending approval requests appear to the user within 2 seconds of being raised, and 100% of operations requiring approval are never executed before approval.
- **SC-011**: Zero provider credentials or other configured secrets appear in the UI after entry, in logs, in execution history, or in exported data, as verified by an automated secret-leak check.
- **SC-012**: Management screens respond to user interactions within 1 second while at least 3 executions and 2 environments run concurrently on the reference machine.
- **SC-013**: From the dashboard, users reach any pending approval or active execution's Live Monitor in one interaction.
- **SC-014**: Stopping or deleting an environment leaves 100% of agents and their non-environment configuration intact.

**Milestone verification staging**: SC-006 is verified in M1 for core permission and self-escalation cases; host-path confinement completes its verification in M3. SC-011 is verified in M2 for provider, execution, and platform-managed environment secrets; host-bridge and MCP secret coverage completes in M3. The full SC-006 and SC-011 criteria are gates only after M3.

## Assumptions

- **Scope of first release**: Stories 1–7 make up the first release's vertical slice (matching brief section 8). Physical host access (Story 8) and MCP integrations (Story 9) are specified here as product requirements but delivered after the core slice is reliable, starting with a minimal set (host folders and a restricted terminal; one MCP server connection type). Everything in brief section 9 (multi-user, teams, remote hosts, marketplace, agent-to-agent collaboration, billing, scheduling, Kubernetes, multi-region, advanced analytics, multi-tenant isolation) is out of scope.
- **Single local user**: One person uses NEXUS on their own machine. The interface and its services are reachable only from that machine and are protected by a credential set up on first run, so other local programs or network peers cannot drive agents. The data model keeps an owner on every record so multi-user support can be added later.
- **Reference machine**: Performance targets assume a modern Linux workstation (8+ CPU cores, 16 GB+ RAM) running the platform and up to 3 concurrent executions and 2 desktop environments locally.
- **Agent interaction with desktops**: In the first release, agents interact with the browser primarily through a browser-automation capability and with the desktop through screenshot plus mouse/keyboard capabilities; both are exposed as separate resources so they can be granted independently.
- **Model providers**: The first release supports at least one hosted provider (using the user's own credentials) and one locally hosted, standard-protocol model endpoint, keeping a fully local option available. Cost estimates rely on published per-token prices and are shown as estimates.
- **Default approval policy**: Conservative defaults — host write/command capabilities and file deletion require approval; browser navigation and reading inside platform-managed environments do not. Users can change every default. Approval requests do not expire unless the user configures an expiry.
- **Default retention**: Execution history is kept until the user deletes it; visual captures and full model request/response captures are kept 30 days by default; all are user-configurable. Model request/response capture is on by default with secret redaction, and can be turned off.
- **Exclusive resources**: Desktop sessions and browser sessions are used by one execution at a time; other executions wait in the queue. Terminals and filesystems can be shared subject to grants.
- **Pause/resume**: Available only where the execution mechanism supports durable suspension; cancel is always available.
- **Technology constraints from the brief and constitution** (recorded here, not restated as functional requirements): React + TypeScript frontend; container-based (Docker) environments in the first release; MCP as the external tool-integration protocol; technology direction per `.specify/memory/constitution.md`, detailed in `plan.md`.
- **Dependencies**: The user has a working container runtime installed and enough disk space for desktop templates; hosted providers require internet access and valid user credentials.
