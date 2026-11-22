# Feature 003: Agent conversations — design

Status: **draft for approval** (2026-11-18). Nothing is built. After approval this feeds `/speckit-specify` for `specs/003-…`.

## Intent and why

Today an agent takes **one task**, runs it as one execution and ends. The owner wants what ChatGPT, Claude and coding
harnesses give: a **conversation**. You talk to an agent; it answers; when it needs to act it uses the same tools it has today
(managed desktop and browser, host folders and terminal, MCP integrations); you keep talking and it continues from where it
was. The owner is the only user. They already use agents through tasks and find "one task, one result" the limiting part.

## Goals

1. A chat per agent, as many conversations per agent as wanted, listed and reopenable.
2. Any message, any time: a plain question gets a plain answer; a request to act makes the agent use tools. **The model
   decides** (no separate "is this a task?" classifier); chat-only turns are cheap and look like chat, not like executions.
3. A message sent while the agent is working is **not lost and does not force a stop**: it is delivered at the agent's next
   step (harness behaviour). A Stop button cancels the current work.
4. Everything the agent does inside a conversation stays visible: each tool call, approval, denial and live desktop is shown in
   the chat (collapsed by default), exactly as it is in an execution today.
5. Zero new authority: permissions, grants, approval policies, audit, redaction, host confinement and MCP trust rules apply
   unchanged. A conversation grants nothing and bypasses nothing.

## Non-goals (v1)

- Token-by-token streaming of the reply (replies arrive per model step, as `agent.message` events do today).
- Editing or regenerating past messages, branching conversations, attachments/images from the user, voice.
- Several agents in one conversation, or agents talking to each other.
- Silent, automatic summarising ("compaction") of long conversations: it keeps the *what* and loses the *why*, and the owner would not see what was dropped. v1 uses a visible, owner-reviewed handoff instead (see Context limit).
- Sharing, export, search across conversations.

## Anti-goals (a failure even if it "works")

- The chat becoming a second permission system, or a path that skips approvals ("it's only a chat message").
- Hiding what the agent did: no tool use may happen without a visible entry in the chat.
- Turning every "hi" into a heavyweight execution that clutters the history and holds resources.
- Breaking the existing task flow: submitting a task from the Agents page keeps working as it does now.

## Constraints from the existing system

- An execution is one task: `queued → initializing → running → completed|failed|cancelled|interrupted`; limits (steps,
  seconds, spend), approvals, resource leases, crash recovery, retention and audit are built around it.
- The step loop checkpoints the transcript after every step and already asks the control plane at each step boundary
  (cancel, pause, limits). A new execution can start from an existing transcript (it arrives in the claim bundle).
- Resource leases are taken per tool call, so a turn that uses no tool holds nothing.
- The agent snapshot is stored per execution; the web talks REST + one WebSocket with topics; local-only, scripted provider
  must be able to drive every test.

## Approaches considered

| | What it is | Trade-off |
|---|---|---|
| **A. Chained executions** | A conversation is a container; every user message starts a *turn* that is a normal execution seeded with the conversation transcript | Reuses states, approvals, limits, recovery, audit. A message during work only lands in the next turn |
| **B. One long execution** | The execution stays alive in a new `waiting_for_user` state | Fluid, but changes the state machine, per-execution limits (a chat lasting days breaks them), idle runner leases and recovery |
| **C. A + injection at the next step** (chosen) | A, plus: a message sent mid-turn becomes *pending*; the step loop picks it up at its next step boundary and injects it before the next model call; if the turn ends first, it starts the next turn | Same reuse as A, harness-like behaviour, small change to the step loop |

Chosen by the owner's direction ("how harnesses and popular chats work") and my recommendation; B rejected for blast radius.

## Design (as decided)

**Model.** A *conversation* belongs to an owner and an agent and has a title (taken from the first message, editable), a
created/last-activity time and an archived flag. Its durable content is the ordered transcript (user messages, assistant
replies, tool calls and results), append-only and checkpointed, surviving restarts.

**Turns.** Each time the agent must act on a message, the platform starts a *turn*: an execution tied to the conversation
(conversation id, turn number) whose starting transcript is the conversation's, whose task text is the user's message, and
whose result is appended back when it ends. All current execution rules apply per turn: limits per turn, approvals, leases,
events, audit. A turn whose model reply used no tool still is a real execution row (so history and recovery stay uniform), but
the UI shows it as plain chat.

**Pending messages.** At most a small queue per conversation. While a turn runs, new messages are stored as pending and shown
in the chat as "will be sent at the next step". At the next step boundary the loop injects them as user messages. If the turn
ends first (answer given, failed, cancelled), the oldest pending message starts the next turn automatically.

**One turn at a time.** A conversation has at most one running turn, however many tabs are open; a second message goes to
the pending queue. A message to an agent that cannot run (missing credential, unavailable model) is refused before anything
starts, with the same error a task submission gives today.

**Stop.** Cancels the running turn (existing cancel semantics, within the existing 5 s target) **and discards pending
messages** (*my call*: after pressing Stop you usually changed your mind; the discarded text returns to the input box so
nothing is lost).

**No router.** The model decides by calling tools or not. The user never labels a message as a task.

**Permissions and approvals.** Unchanged and per call. An approval needed mid-conversation appears inline in the chat (approve
or reject there) and in the existing approvals tray; the turn waits as it does today.

**Agent changes.** Editing the agent (instructions, model, tools, grants) applies from the next turn (each turn snapshots the
agent); the chat shows a one-line note. A deleted agent leaves its conversations readable and closed to new messages.

**Context limit and handoff.** The conversation transcript is sent in full, and the chat header shows a **meter**: context used
(of the model's window) and what the conversation has cost so far. Replaying the whole history every turn makes cost grow
quickly, and agents rush near the limit, so at about **60 %** of the window the chat suggests *"Continue in a new
conversation"*. That asks the agent for a short **handoff note** (what was done and why, decisions and rejected options,
open problems, next steps, and the state of any machine or folder in use), shows it to the owner **to read and edit**, and
starts a new conversation seeded with it and linked back to the old one. Nothing is dropped silently. Past the window the
next message is refused with that same explanation. (Idea taken from the harness-engineering course: continuity must come
from explicit written state, not from the model's memory; a fresh session is only as good as its handoff.)

**Consistent after any interruption.** A turn that crashes, is cancelled or hits a limit leaves the conversation at its last
checkpoint: the transcript never contains a half-written entry or a tool call without its outcome, queued messages survive,
and the next message starts a clean turn. Resources taken during the turn are released as they are today.

**History and retention.** The Executions history groups turns under their conversation; chat-only turns are not listed as
separate executions. Deleting a conversation removes its turns' history and blobs per the existing deletion rules; audit
records stay. Retention settings apply per turn as today.

**UI.** The chat lives where the agent card reserves "Conversation — coming soon", with a conversation list per agent, an
input box (Enter sends, Shift+Enter newline), a context/cost meter, pending-message chips, a Stop button, collapsible tool-call entries, inline
approval cards and a link to the live desktop for runs that use one. Realtime updates over a new `conversation:<id>` topic.
Same accessibility bar as the rest (keyboard, axe, reduced motion, states for loading/empty/error).

**Tests.** The scripted provider must support multi-turn scripts so every behaviour above is testable offline: reply-only
turn, tool turn, message injected mid-turn, message pending when the turn ends, Stop discarding pending, approval inside a
chat, restart mid-turn, agent edited between turns, context-limit refusal.

## Left to the builder

The handoff note format and its prompt, storage shape (conversation and message tables vs. reusing transcript entries), the exact heartbeat/claim contract change for
pending messages, ids and REST/WS payloads, how the context-window size is learned per provider/model, the history grouping
query, and the migration. These must keep the constitution's rules (default deny, redaction, append-only audit) and the
existing contracts versioned in `packages/contracts`.

## Open points I decided without asking (check them)

1. Many conversations per agent, listed per agent (not one eternal chat).
2. Stop also discards pending messages (text goes back to the input).
3. Reply granularity per step, no token streaming in v1.
4. Chat-only turns still create an execution row, hidden from the history list.
5. No silent compaction in v1; a context/cost meter, a suggestion at about 60 % and an owner-reviewed handoff into a new conversation, refusal only past the window.
6. One running turn per conversation; extra messages queue (self-review of the draft added this).
