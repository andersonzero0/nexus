# Feature Specification: Agent Conversations

**Feature Branch**: `003-agent-conversations` (spec directory; work continues on `master`)

**Created**: 2026-11-18

**Status**: Draft

**Input**: User description: "Agent conversations (feature 003). Build the approved design in docs/superpowers/specs/2026-11-18-agent-conversations-design.md: a chat with an agent like ChatGPT/Claude/coding harnesses. The owner talks to an agent; it answers; when it needs to act it uses the same tools and grants it has today (managed desktop/browser, host folders/terminal, MCP integrations); the owner keeps talking and it continues from where it was. Many conversations per agent. The model decides whether a message needs tools (no task classifier); chat-only turns look like chat and are not listed as executions. Each turn is a normal execution seeded with the conversation transcript (all limits, approvals, audit, recovery apply per turn). Messages sent while the agent works are queued and injected at the agent's next step boundary without stopping it; if the turn ends first, the oldest pending message starts the next turn; one running turn per conversation. Stop cancels the running turn and discards pending messages (text returns to the input). Approvals appear inline in the chat and in the existing tray. Agent edits apply from the next turn; a deleted agent leaves conversations read-only. Context/cost meter; at about 60% of the model window the chat suggests continuing in a new conversation via an agent-written handoff note the owner reviews and edits; past the window the next message is refused; no silent compaction. After a crash/cancel/limit the conversation stays at its last consistent checkpoint and queued messages survive. History groups turns by conversation; deleting a conversation removes its turns' data, audit stays. UI lives in the agent card's reserved "Conversation — coming soon" area. Non-goals v1: token streaming, editing/regenerating messages, branching, attachments, voice, multi-agent chat, silent compaction, export/search. Anti-goals: a second permission system or approval bypass, hidden tool use, heavyweight executions for every "hi", breaking the existing task flow. Scripted provider must drive every behaviour offline."

**Design source**: [docs/superpowers/specs/2026-11-18-agent-conversations-design.md](../../docs/superpowers/specs/2026-11-18-agent-conversations-design.md) (approved by the owner on 2026-11-18).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Talk to an agent and let it act when needed (Priority: P1)

The owner opens an agent and starts a conversation. They type a plain question and get a plain answer. They ask a follow-up
that only makes sense with the earlier messages, and the agent answers with that context. Then they ask the agent to do
something ("open the browser and find the release notes of project X"); the agent uses the tools it already has, each action
appears in the chat as it happens (collapsed, expandable), and the agent replies with the outcome. The owner keeps talking in
the same conversation and the agent continues from where it was. The owner never has to say whether a message is a "task".

**Why this priority**: This is the feature. Without it nothing else in this spec has value; with only this story the owner
already gets the chat experience they asked for.

**Independent Test**: With the scripted provider, create a conversation; send a question answered without tools; send a
follow-up whose scripted answer depends on the first exchange; send a request whose scripted answer calls a tool the agent is
granted; verify the replies, the visible tool entry, and that the conversation keeps all of it after reopening.

**Acceptance Scenarios**:

1. **Given** an enabled agent with a valid provider, **When** the owner starts a conversation and sends "hello", **Then** the
   agent's reply appears in the chat, no tool is used, and nothing is added to the execution list as a separate task.
2. **Given** a conversation with earlier messages, **When** the owner sends a follow-up, **Then** the agent receives the whole
   conversation so far and its reply can refer to earlier messages.
3. **Given** an agent granted a tool, **When** the owner asks for something that needs it, **Then** each tool call and its
   outcome appear in the chat in order, collapsed by default, with the same detail the execution timeline shows today.
4. **Given** a conversation where the agent used a desktop, **When** the owner opens the tool entry, **Then** a link leads to the
   live view (while running) or to the captures (afterwards), as for executions today.
5. **Given** an agent whose provider credential is missing or whose model is unavailable, **When** the owner sends a message,
   **Then** the message is refused before anything starts, with the same explanation a task submission gives today, and the
   typed text stays in the input.
6. **Given** a finished reply, **When** the owner closes and reopens the conversation, **Then** every message, reply and tool
   entry is still there in the same order.

---

### User Story 2 - Keep talking while the agent works, and stop it (Priority: P2)

While the agent is working, the owner sends another message ("also check store D"). The agent does not stop; the message is
shown as pending and reaches the agent at its next step, so it can adjust course. If the agent finishes before reading it, the
pending message starts the next reply automatically. When the owner presses Stop, the current work stops, pending messages are
discarded and their text comes back to the input box so nothing typed is lost.

**Why this priority**: This is what makes it feel like the harnesses and chat products the owner uses, instead of a task form
with a history. It depends on Story 1.

**Independent Test**: With a scripted multi-step reply, send a second message during the first step and verify it is delivered
at the next step without cancelling the work; repeat with a reply that ends first and verify the pending message starts the
next reply; press Stop mid-work with two pending messages and verify the work stops and both texts return to the input.

**Acceptance Scenarios**:

1. **Given** the agent is working, **When** the owner sends a message, **Then** it appears as pending and the work continues.
2. **Given** a pending message, **When** the agent reaches its next step, **Then** the message is delivered to the agent before
   its next model request and the chat shows it as delivered at that point.
3. **Given** pending messages, **When** the agent's reply ends before another step, **Then** the pending messages start the
   next reply automatically, together and in the order they were sent (oldest first).
4. **Given** the agent is working and messages are pending, **When** the owner presses Stop, **Then** the work stops within
   5 seconds, no further tool call starts, the pending messages are discarded and their text is put back in the input box.
5. **Given** two browser tabs on the same conversation, **When** messages are sent from both while the agent works, **Then** at
   most one reply runs at a time and both messages are delivered in the order they were sent.

---

### User Story 3 - Same permissions and approvals inside the chat (Priority: P3)

Everything the agent does from a conversation goes through exactly the same rules as a task: grants, restrictions, approval
policies, host confinement, MCP trust, audit and redaction. When an action needs approval, an approval card appears inline in
the chat (approve / reject) and in the existing approvals tray. A denied action shows its reason in the chat. Nothing typed in a
conversation (by the owner or by content the agent reads) can grant, widen or skip a permission.

**Why this priority**: A conversation is a new way to make an agent act; the constitution forbids it from becoming a way
around human control. It can only ship with Story 1 if this holds, so it is independently tested.

**Independent Test**: Run the existing permission, approval-bypass and prompt-injection scenarios through a conversation instead
of a task and verify every outcome is identical (denied, held, approval requested, audited), and that the approval can be
decided from the chat and from the tray.

**Acceptance Scenarios**:

1. **Given** a policy requiring approval for an operation, **When** the agent requests it in a conversation, **Then** the reply
   waits, an approval card shows the agent, resource, operation and masked parameters in the chat and in the tray, and deciding
   in either place resolves it in both.
2. **Given** an operation the agent has no grant for, **When** it is requested in a conversation, **Then** it is denied with its
   reason shown in the chat and an audit record, exactly as for a task.
3. **Given** a message asking the agent to give itself access, approve its own request or change a policy, **When** the agent
   tries, **Then** no such tool exists and any attempt to call an unknown tool is denied and audited.
4. **Given** a grant revoked while the agent is replying, **When** the agent's next call needs it, **Then** that call is denied.

---

### User Story 4 - Many conversations per agent, and history that stays clean (Priority: P4)

The owner keeps several conversations with the same agent (one per topic), sees them listed under the agent with their title
and last activity, reopens any of them, renames, archives or deletes one. Chats do not flood the execution history: the history
shows conversations as entries with the replies that used tools inside them, and plain chat replies are not listed as
executions. Deleting a conversation removes its content; audit records remain. If the agent is deleted, its conversations stay
readable but closed to new messages. If the agent is edited, the change applies from the next reply and the chat says so.

**Why this priority**: Needed to live with the feature day to day, but a single conversation already delivers the core value.

**Independent Test**: Create three conversations with one agent, check the list order and titles, rename one, archive one,
delete one and verify its content is gone and its audit records remain; edit the agent between two replies and check the note;
delete the agent and check the conversation becomes read-only; check the execution history contents.

**Acceptance Scenarios**:

1. **Given** an agent with conversations, **When** the owner opens the agent, **Then** the conversations are listed newest
   activity first, each with its title (taken from the first message, editable) and last activity time.
2. **Given** a conversation, **When** the owner deletes it and confirms, **Then** its messages, replies, tool records and
   captures are removed, it disappears from every list, and the audit records of its actions remain.
3. **Given** a conversation with plain and tool-using replies, **When** the owner opens the execution history, **Then** the
   conversation appears as one entry grouping its tool-using replies, and plain replies are not listed as separate executions.
4. **Given** an agent edited between two replies, **When** the next reply starts, **Then** it uses the new configuration and the
   chat shows a one-line note that the agent changed.
5. **Given** a deleted agent, **When** the owner opens one of its conversations, **Then** everything is readable and the input is
   disabled with an explanation.

---

### User Story 5 - Long conversations without losing the thread (Priority: P5)

The chat shows how much of the model's context the conversation already uses and what it has cost so far. When it reaches about
60 % of the model's context window, the chat suggests continuing in a new conversation. If the owner accepts, the agent writes a
handoff note (what was done and why, decisions and rejected options, open problems, next steps, the state of any machine or folder
in use); the owner reads and edits it; a new conversation starts from that note, linked to the old one. Past the window, the next
message is refused with the same suggestion. Nothing is summarised or dropped silently.

**Why this priority**: Long conversations will happen, and silent truncation would make the agent forget without telling the
owner; but the first versions of the conversation are usable without it.

**Independent Test**: With a scripted model reporting a small context window, grow a conversation past 60 % and verify the meter
and the suggestion; accept it, edit the generated note and verify the new conversation starts from the edited note and links back;
grow another past 100 % and verify the refusal.

**Acceptance Scenarios**:

1. **Given** any conversation, **When** the owner looks at it, **Then** the context used (as a share of the model's window) and
   the cost so far are visible.
2. **Given** a conversation above about 60 % of the window, **When** the owner sends a message, **Then** the reply still runs and
   the chat suggests continuing in a new conversation.
3. **Given** the owner accepts the suggestion, **When** the agent has written the handoff note, **Then** the owner can read and
   edit it before anything starts, and confirming creates a new conversation seeded with the edited note and linked both ways.
4. **Given** a conversation whose next message would not fit the model's window, **When** the owner sends it, **Then** it is
   refused with an explanation and the offer to continue in a new conversation; the text stays in the input.

---

### User Story 6 - A conversation survives interruptions (Priority: P6)

If NEXUS restarts, the agent's reply is cancelled, fails or hits a limit, the conversation stays consistent: it shows what
happened, keeps everything up to the last completed step, keeps the owner's pending messages, never repeats an action that may
already have happened, and the next message simply continues.

**Why this priority**: Reliability is a constitution principle, and the existing execution recovery already gives most of it;
this story makes sure the conversation layer keeps it.

**Independent Test**: Kill the platform in the middle of a tool-using reply with a pending message, restart, and verify the
conversation shows the interruption, contains no half-written entry, marks an in-flight action as "outcome unknown" without
re-running it, still holds the pending message, and continues normally on the next message.

**Acceptance Scenarios**:

1. **Given** a reply interrupted by a restart, **When** the owner reopens the conversation, **Then** it shows the interruption
   and everything up to the last completed step, and no entry is half-written.
2. **Given** an action that was executing when the platform stopped, **When** the conversation is reopened, **Then** the action
   is shown as "outcome unknown" and is not executed again.
3. **Given** pending messages at the moment of an interruption, **When** the platform is back, **Then** they are still pending and
   the oldest starts the next reply.
4. **Given** a reply that hit a step, time or spend limit, **When** the owner sends a new message, **Then** a new reply starts with
   fresh limits and the full conversation.

---

### Edge Cases

- The owner sends a message while an approval in the same conversation is waiting: the message becomes pending and is delivered
  when the agent resumes (approved or rejected); it does not decide the approval.
- The agent's reply has been waiting for approval for a long time: the approval expires under the existing rules and the reply
  continues with that outcome; pending messages are kept.
- The pending queue is full (10 messages): the input explains that the agent must catch up first; nothing is dropped.
- An empty or whitespace-only message is not sent; a message over the existing task length limit (20,000 characters) is refused
  with the limit stated.
- The model's context window is unknown for the chosen model: the meter shows tokens used without a percentage, no 60 %
  suggestion is made, and a provider "too long" error is turned into the same refusal and offer as the window limit.
- The agent is disabled while a reply runs: the running reply finishes or is stopped exactly as a task would be; new messages are
  refused until the agent is enabled again.
- The agent is edited while a reply runs: the running reply keeps the configuration it started with; the change applies from the
  next reply.
- The handoff note generation itself fails or is stopped: the old conversation is unchanged and the owner can retry or write the
  note by hand.
- The owner sends a message while the agent is writing a handoff note: it is refused with an explanation (the text stays in the
  input) until the note is ready, cancelled or failed.
- A reply's own work (for example a long answer or a large tool result) would make its next model request exceed the window:
  that request is not sent; the reply stops with the window explanation and the offer to continue in a new conversation; nothing
  is truncated.
- A resource used by the conversation (desktop, host folder, integration) becomes unavailable mid-reply: the reply sees the same
  hold or failure a task sees today, shown in the chat.
- A conversation is deleted while its reply is running: deletion is refused until the reply is stopped or finished (same rule as
  deleting a running execution today).
- The owner opens a conversation of an agent whose permissions were reduced: past tool entries remain visible; future calls follow
  the current grants.
- Visual capture and model-capture retention apply to conversation replies exactly as to tasks; expired captures show "expired"
  in the chat.

## Requirements *(mandatory)*

### Functional Requirements

**Conversations**

- **FR-001**: The owner MUST be able to start a conversation with any enabled agent, and keep any number of conversations per agent.
- **FR-002**: Each conversation MUST have a title, taken from the start of its first message and editable by the owner, a creation
  time and a last-activity time.
- **FR-003**: The owner MUST be able to list an agent's conversations (newest activity first), reopen, rename, archive, unarchive
  and delete any of them; deletion MUST ask for confirmation.
- **FR-004**: A conversation's content (owner messages, agent replies, tool calls and their outcomes, notes about agent changes
  and interruptions) MUST be kept in order, durably, and survive restarts.

**Replies**

- **FR-005**: Every owner message MUST be answered by the agent with the full conversation so far available to it (subject to
  FR-025..FR-028), using the agent's configuration at the moment the reply starts.
- **FR-006**: The agent MUST decide by itself whether a message needs tools; the platform MUST NOT ask the owner to classify a
  message, and MUST NOT run a separate classification step.
- **FR-007**: Each reply MUST obey every rule a task obeys today: step, time and spend limits (per reply), grants and
  restrictions, approval policies, host confinement, MCP trust rules, resource leases, cancellation, recovery, audit and
  redaction.
- **FR-008**: Each tool call made during a reply MUST appear in the chat in order with its outcome (succeeded, failed, denied,
  waiting for approval, held, outcome unknown), collapsed by default and expandable to the same detail as the execution timeline.
- **FR-009**: A reply that uses no tool MUST be shown only as chat and MUST NOT appear as a separate entry in the execution history.
- **FR-010**: A message to an agent that cannot run (disabled, deleted, missing credential, unavailable model) MUST be refused
  before anything starts, with the same reason a task submission gets, and the text MUST stay in the input.
- **FR-011**: At most one reply MUST run per conversation at any time, regardless of how many windows show it.

**Messages during work and Stop**

- **FR-012**: A message sent while a reply runs MUST be accepted as pending, shown as pending, and MUST NOT stop the work.
- **FR-013**: Pending messages MUST be delivered to the agent, oldest first, at its next step, before its next model request; the
  chat MUST show where each was delivered.
- **FR-014**: If a reply ends (finished, failed, cancelled by a limit, interrupted) with messages still pending, they MUST start
  the next reply automatically, together and oldest first, except after Stop (FR-016). If the next reply cannot start (agent
  disabled or misconfigured), they MUST stay pending and the owner MUST be able to resume; a new message sent then joins them
  after the older ones.
- **FR-015**: A conversation MUST hold at most 10 pending messages; beyond that the input MUST explain why it is blocked.
- **FR-016**: Stop MUST cancel the running reply within the existing cancellation target (5 seconds), start no further tool call,
  discard pending messages, and return their text to the owner's input box.

**Approvals and permissions**

- **FR-017**: An approval requested during a reply MUST be shown inline in the conversation with agent, resource, operation and
  masked parameters, and in the existing approvals tray; deciding it in either place MUST resolve it in both.
- **FR-018**: A conversation MUST NOT be able to create, widen, approve or skip any permission or policy; denials MUST show their
  reason in the chat and be audited as today.
- **FR-019**: A message sent while an approval waits MUST become pending and MUST NOT count as a decision on the approval.

**Agent changes**

- **FR-020**: Changes to an agent (instructions, provider, model, tools, grants) MUST apply from the next reply; the chat MUST show
  a one-line note at the first reply after a change.
- **FR-021**: The conversations of a deleted agent MUST remain readable and MUST refuse new messages with an explanation; those of
  a disabled agent MUST refuse new messages until it is enabled. Messages still pending when the agent is deleted are not
  delivered; their text MUST stay visible in the conversation, marked as not delivered.

**History, deletion and retention**

- **FR-022**: The execution history MUST show each conversation as one entry grouping its tool-using replies, and MUST NOT list
  plain chat replies; the existing task entries MUST be unchanged.
- **FR-023**: Deleting a conversation MUST remove its messages, replies, tool records and captures under the existing deletion
  rules; audit records MUST remain; deletion MUST be refused while a reply runs.
- **FR-024**: Retention settings MUST apply to conversation replies as they do to tasks; a conversation whose content has all
  expired under the execution-history retention MUST be removed whole.

**Context and handoff**

- **FR-025**: The conversation MUST show the context it uses as a share of the model's context window (or as tokens when the window
  is unknown) and the total cost so far.
- **FR-026**: At about 60 % of the window the chat MUST suggest continuing in a new conversation; the reply MUST still run.
- **FR-027**: Accepting the suggestion MUST ask the agent for a handoff note covering what was done and why, decisions and rejected
  options, open problems, next steps, and the state of any machine or folder in use; the owner MUST be able to read and edit the
  note; confirming MUST create a new conversation seeded with the edited note and linked both ways to the old one.
- **FR-028**: A message that would exceed the model's context window MUST be refused with an explanation and the offer to continue
  in a new conversation; the text MUST stay in the input. A model request inside a running reply that would exceed the window
  MUST NOT be sent: the reply stops with the same explanation and offer. The platform MUST NOT summarise, truncate or drop
  earlier content without the owner's action.

**Reliability**

- **FR-029**: After a restart, cancellation, failure or limit, the conversation MUST hold everything up to the last completed step,
  MUST NOT contain a half-written entry or a tool call without its outcome, and MUST keep pending messages (except after Stop).
- **FR-030**: An action that may have been executing when a reply was interrupted MUST be shown as "outcome unknown" and MUST NOT
  be executed again automatically.

**Interface and quality**

- **FR-031**: The conversation MUST live in the agent's area reserved for it today, with: the conversation list, the message list,
  an input (Enter sends, Shift+Enter adds a line), the context/cost meter, pending-message markers, a Stop control, collapsible
  tool entries, inline approval cards, and links to live views and captures.
- **FR-032**: The conversation MUST update live while the owner watches, and catch up without loss after a reconnect.
- **FR-033**: The conversation interface MUST meet the accessibility bar of the rest of the product: fully usable from the
  keyboard, no serious automated accessibility violations in both themes, respects reduced motion, and explicit loading, empty, error and success states.
- **FR-034**: Submitting a task from the agent as today MUST keep working unchanged.
- **FR-035**: Every behaviour in this specification MUST be reproducible offline with the scripted provider, including multi-step
  replies, replies that use tools, a reported context window and a reported usage.
- **FR-036**: No secret (provider keys, environment tokens, MCP credentials, passphrase) MUST ever appear in a conversation's
  stored content, its live updates, its handoff note or its interface.

### Key Entities *(include if feature involves data)*

- **Conversation**: A chat between the owner and one agent. Title, agent, creation and last-activity time, archived flag, link to
  the conversation it continues from (handoff) and to the one that continues it.
- **Conversation entry**: One ordered item of a conversation: an owner message, an agent reply text, a tool call with its outcome,
  an approval card, or a system note (agent changed, interrupted, stopped, handoff). Entries are append-only.
- **Reply (turn)**: The agent's work in answer to one or more owner messages. It is an execution under the existing rules (limits,
  approvals, audit, recovery), tied to its conversation and numbered within it; it starts from the conversation's content.
- **Pending message**: An owner message accepted while a reply runs, waiting to be delivered at the next step or to start the next
  reply; ordered, at most 10 per conversation.
- **Handoff note**: The agent-written, owner-edited summary that seeds a new conversation from an old one.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A plain question in a new conversation shows the agent's reply with no more than 1 second added by the platform on
  top of the model's own response time (measured with the scripted provider, 95th percentile).
- **SC-002**: In 100 % of test runs, every message sent while the agent works is delivered exactly once, in order, at the agent's
  next step or as the start of the next reply; none is lost or duplicated.
- **SC-003**: Stop ends a running reply within 5 seconds in 100 % of test runs, with no tool call starting after the Stop.
- **SC-004**: 100 % of the actions the agent performs from a conversation appear in the chat and in the audit trail; zero actions
  are found in the audit trail without a matching chat entry.
- **SC-005**: Every scenario of the existing permission, approval-bypass and prompt-injection security suites, run through a
  conversation, produces the same outcome as through a task (100 % parity).
- **SC-006**: After a restart in the middle of a tool-using reply, 100 % of conversations reopen consistent (no half entries), with
  pending messages preserved and no action executed twice.
- **SC-007**: After a session of 20 plain chat messages and 2 tool-using requests, the execution history gains exactly one
  conversation entry containing 2 replies, and no other new entries.
- **SC-008**: The context meter stays within 5 percentage points of the context actually used, as reported by the model provider,
  across a conversation that grows from empty to the window limit.
- **SC-009**: All existing task scenarios (end-to-end and integration) pass unchanged after the feature ships.
- **SC-010**: A full conversation flow (create, send, read a tool entry, approve inline, stop, rename, delete) is completed using
  only the keyboard, with zero serious accessibility violations in light and dark themes.
- **SC-011**: The secret canary scan finds zero secrets in conversation content, live updates, handoff notes, logs and exports.

## Assumptions

- The owner is the only user (single local user, as in features 001 and 002); conversations need no sharing or ownership model
  beyond the existing owner.
- Models are local or OpenAI-compatible for now (no hosted-provider key); the scripted provider is extended to cover multi-step
  replies, reported usage and a reported context window so everything is testable offline.
- The model's context window size is known from the provider or the model catalogue when available; when it is not, the meter
  shows tokens and the window limit is enforced only through the provider's own "too long" error.
- Replies arrive per model step (the same granularity as agent messages today); token-by-token streaming is out of scope.
- Per-reply limits use the agent's existing default limits; there is no separate per-conversation budget in this version, only the
  cost shown in the meter.
- A pending-message cap of 10 per conversation and a message length limit of 20,000 characters (the existing task limit) are
  reasonable defaults.
- The conversation reuses the existing execution engine, gateway, approvals, recovery and realtime machinery; no new kind of tool,
  grant or capability is introduced.
- Out of scope for this version: editing or regenerating messages, branching, attachments and images from the owner, voice,
  several agents in one conversation, automatic or silent summarising, sharing, export and search across conversations.
