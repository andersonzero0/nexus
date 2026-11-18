# Feature Specification: NEXUS Visual Redesign and Canvas Workspace

**Feature Branch**: `002-nexus-visual-redesign` (spec directory; work continues on `master`)

**Created**: 2026-11-17

**Status**: Implemented (2026-11-18) — all 156 tasks done and validated; SC-001/SC-002 (usability sessions) await the human protocol in `checklists/usability.md`

**Input**: User description: "NEXUS visual redesign and canvas workspace: replace the generic, personality-less look of the web app with a beautiful, modern, minimalist interface with strong personality, inspired by modern minimalist AI-tool products. The main screen becomes an infinite canvas workspace, in the spirit of Excalidraw and Langflow, where the user manages resources visually and intuitively: agents, environments and resources appear as blocks that can be dragged, and drawing a connection from an agent to a resource creates the permission with its capabilities chosen in a small inline panel; removing the connection revokes it; environments show live status, utilization and lifecycle actions directly on their block; running tasks and pending approvals are visible on the canvas. The existing list pages remain as secondary, fully accessible views. Personality comes from the Piixpal pixel-creature and Stick It Up sticker components. A distinctive typeface, a coherent icon set, design tokens, light and dark themes, restyling of every existing screen. This work has priority over the remaining user stories of feature 001 (US6 onward). Frontend only."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - One new identity across every screen (Priority: P1)

The person opens NEXUS and every screen — sign-in, home, agents, tasks and the live monitor, environments, resources, approvals, providers, settings — looks like one deliberate, beautiful, minimalist product with its own character: a distinctive typeface, a coherent set of icons, a restrained palette, generous space, and consistent buttons, dialogs, forms, lists and status marks. Light and dark themes both look intentional. Nothing they could do before is lost or moved out of reach.

**Why this priority**: This is the complaint that started the feature ("horrível e sem personalidade"). It delivers value on its own, even before the canvas exists, and every later story builds on it.

**Independent Test**: Walk every existing screen in both themes. All of them share the same type, icons, colors, spacing and component look; every action that worked before still works; automated accessibility checks pass on each screen.

**Acceptance Scenarios**:

1. **Given** any screen of the product, **When** the user opens it in light or dark theme, **Then** it uses the shared typeface, icon set, color roles, spacing and component styling, with no leftover default look.
2. **Given** the user's system prefers dark (or light), **When** they first open NEXUS, **Then** it starts in that theme, and they can switch at any time and the choice is remembered.
3. **Given** a status (running, waiting for approval, failed, unavailable…), **When** it is shown anywhere, **Then** it is recognizable by label and icon, never by color alone, and looks the same everywhere.
4. **Given** the previous version's flows (create agent, run task, grant access, approve, start/stop environment), **When** the user repeats them, **Then** each still works with the same outcome.

---

### User Story 2 - See and arrange everything on an infinite canvas (Priority: P1)

The main screen is a canvas. Agents, environments and resources appear as blocks the user can drag anywhere, pan and zoom around, and tidy as they like, the way they would on a whiteboard. Each block shows who or what it is, its status and the few facts that matter. The arrangement is remembered. The user can create things from the canvas (new agent, new environment, register a resource) and search to jump to any block.

**Why this priority**: The canvas is the new way to administer NEXUS and the heart of the intuitive experience the user asked for.

**Independent Test**: With a few agents, environments and resources present, the user drags blocks, pans and zooms, reloads the page, and finds everything exactly where they left it; they create a block from the canvas and find it listed in the matching list page.

**Acceptance Scenarios**:

1. **Given** existing agents, environments and resources, **When** the user opens the main screen, **Then** each appears as a block with its name, kind, status and key facts, laid out so none overlaps on first view: an agent shows its name, model and reasoning effort; a machine (environment) shows its operating system, CPU and memory (configured and in use) and the resources it offers.
2. **Given** the canvas, **When** the user drags a block, pans or zooms, **Then** it responds immediately and smoothly, and the arrangement is still there after a reload.
3. **Given** a large canvas, **When** the user searches by name, **Then** the view moves to that block and highlights it.
4. **Given** a thing is created or deleted elsewhere (another list page, another browser tab, an agent's activity), **When** the change happens, **Then** the canvas shows it within seconds without a refresh.
5. **Given** an empty workspace, **When** the user opens the canvas, **Then** a friendly first-run guide invites them to create their first agent and environment.

---

### User Story 3 - Draw a line to give or take away access (Priority: P1)

To let an agent use a resource, the user draws a connection from the agent's block to the resource's block — or to a whole machine, to give access to several of its resources at once. A small panel opens right there to choose which capabilities the agent gets (and any limits), and confirming creates the permission. The connection stays visible as a line, labelled with what it allows. Selecting the line lets the user change it or remove it; removing it revokes the access, with the same immediate effect as before. Refused connections explain why.

**Why this priority**: This is the headline interaction: turning permissions from a dialog full of checkboxes into something visible and obvious. It also makes "who can touch what" readable at a glance, which supports the product's safety goals.

**Independent Test**: Connect an agent to an environment's desktop, choose capabilities, and run a task that uses it; then delete the line and confirm the next action of a running task is refused and the access views show it gone.

**Acceptance Scenarios**:

1. **Given** an agent block and a compatible resource block, **When** the user drags from one to the other, **Then** an inline panel lists the capabilities that resource offers, with sensible defaults and the ones needing approval marked, and confirming creates the connection and the permission.
2. **Given** a connection, **When** the user selects it, **Then** they see what it allows and any limits, and can change them (same rules as today) or remove the connection.
3. **Given** the user removes a connection while a task is running, **When** the task next uses that resource, **Then** the action is refused exactly as revocation works today, and the timeline says so.
4. **Given** an invalid pairing (a resource type the agent has no tool for, an unavailable resource, a duplicate), **When** the user tries to connect, **Then** the line is not created and a plain message explains what to do.
5. **Given** the access views of an agent or a resource, **When** compared with the canvas, **Then** both always show the same set of permissions.
6. **Given** an agent block and a machine block, **When** the user drags the line onto the machine itself, **Then** the panel lists every resource of that machine (screen, browser, terminal, files…) with its capabilities grouped, and confirming creates one permission per chosen resource, drawn as a single line to the machine labelled with what it allows; dropping on one specific resource of the machine opens the same panel focused on that resource.
7. **Given** a single line between an agent and a machine, **When** the user selects it, **Then** they see and can change or remove the access per resource, or remove all of it at once.

---

### User Story 4 - Run an environment right from its block (Priority: P2)

Each environment block shows its live state (starting, running, stopped, failed with the reason), CPU and memory use, the resources it exposes, and who is using it. Start, stop, restart, edit and delete are on the block. Actions that would disturb running work ask for the same confirmation as today, listing the affected tasks, and deleting says which agents lose access and removes their connections from the canvas.

**Why this priority**: Environments are the most hands-on resource; having their controls where the user is looking removes a trip to another page.

**Independent Test**: From the canvas only, create an environment, stop it while a task is waiting for approval (confirmation appears), cancel, confirm, start it again, then delete it and watch its resources and connections disappear.

**Acceptance Scenarios**:

1. **Given** an environment block, **When** its state or utilization changes, **Then** the block updates live, and an unavailable utilization is shown as unavailable, not as zero.
2. **Given** an environment in use, **When** the user stops, restarts or deletes it, **Then** the confirmation lists the affected tasks and nothing happens until they confirm.
3. **Given** a failed environment, **When** the user looks at its block, **Then** the reason is visible without opening anything else.
4. **Given** an environment is deleted, **When** the canvas updates, **Then** its resource blocks and every connection to them are gone, while agent blocks stay.

---

### User Story 5 - Watch work and approve from the canvas (Priority: P2)

Running tasks are visible on the canvas: an agent block shows what it is doing, and while it uses a resource the connection shows activity. A pending approval appears on the canvas at the agent and resource involved, impossible to miss, and can be approved or rejected right there (with the same masked parameters and information as today). Opening a task from the canvas leads to the live monitor with timeline and screen.

**Why this priority**: It ties the canvas to the product's core promise — observe and control autonomous work — rather than leaving it a static diagram.

**Independent Test**: Start a task that needs approval; the request shows on the canvas within seconds; approving it there resumes the task and the canvas shows the activity end; opening the task reaches the live monitor.

**Acceptance Scenarios**:

1. **Given** a running task, **When** the user views the canvas, **Then** the agent block shows its current activity and the resource in use is marked as in use.
2. **Given** a pending approval, **When** it is created, **Then** it appears on the canvas within 2 seconds, visually prominent, with approve and reject controls and the same details as the approvals page.
3. **Given** the user opens a task from the canvas, **When** they arrive at the live monitor, **Then** they can return to the canvas where they were.

---

### User Story 6 - Everything is possible without a mouse (Priority: P2)

A user who cannot or does not use a pointer can do everything the canvas offers: move between blocks, read what each is, create and remove connections, run environment actions, approve requests, create and delete blocks. Screen-reader users hear the same information the canvas shows, including connections and live changes. The list pages remain complete alternatives for the same tasks.

**Why this priority**: The product's accessibility requirements are non-negotiable and a drawing surface is where they are easiest to break; this must hold from the first release of the canvas.

**Independent Test**: Using only the keyboard (and a screen reader), complete the scenarios of Stories 2–5; run the automated accessibility checks on the canvas in both themes with no violations.

**Acceptance Scenarios**:

1. **Given** the canvas, **When** the user navigates with the keyboard only, **Then** focus moves predictably between blocks and their controls, is always visible, and never gets trapped.
2. **Given** two blocks, **When** the user wants to connect them without a pointer, **Then** a keyboard route lets them choose source, target and capabilities and confirm.
3. **Given** a screen reader, **When** blocks, connections and live changes occur, **Then** they are announced in plain language ("Researcher can use Lab Desktop: see screen, use mouse and keyboard").
4. **Given** the user prefers reduced motion, **When** they use any screen, **Then** decorative movement and animated characters are off or still, and nothing essential depends on motion.

---

### User Story 7 - Personality that delights without getting in the way (Priority: P3)

Small pixel creatures and hand-drawn stickers give NEXUS its character: they greet a first-time user, keep empty pages company, entertain during waits, and celebrate small wins (an environment started, a task finished, access granted). They react to being poked or hovered, and can be turned off. They never cover operational information, never block a click, and never appear in the middle of dense monitoring views.

**Why this priority**: This is the "personality" the user asked for, but it is decoration on top of a usable product, so it comes after the product works.

**Independent Test**: Visit empty states, first-run, a loading wait and a success moment and see characters; confirm none overlaps information or blocks interaction, that turning them off removes them everywhere, and that reduced motion makes them still.

**Acceptance Scenarios**:

1. **Given** a screen with nothing to show yet, **When** it opens, **Then** a character and a short, friendly line explain what to do next.
2. **Given** a success moment, **When** it happens, **Then** a brief, subtle celebration appears and goes away on its own.
3. **Given** the user turns personality off in settings, **When** they use the product, **Then** no creature or sticker appears anywhere and nothing looks broken or empty.
4. **Given** the live monitor, timeline, approvals and any dense data view, **When** they are shown, **Then** no animated character moves over them.

---

### User Story 8 - Annotate the canvas like a whiteboard (Priority: P3)

The user can add light annotations on the canvas to organize and explain their workspace: sticky notes, free text, simple arrows and rectangles, and labelled group areas drawn around several blocks (for example "Research team"). Annotations are drawn, moved, resized, edited and deleted like blocks. They are only for the person's own organization: they have no effect on agents, environments, resources or permissions. There is no freehand pencil.

**Why this priority**: It gives the canvas the whiteboard feel the user asked for ("como se fosse no Excalidraw") and helps people make sense of larger workspaces, but nothing in the product depends on it.

**Independent Test**: Add a note, a text label, an arrow and a group area around three blocks; move the group and see the blocks inside move with it; reload and find everything in place; confirm that deleting an annotation changes nothing in the system.

**Acceptance Scenarios**:

1. **Given** the canvas, **When** the user adds a sticky note, text, arrow, rectangle or group area, **Then** it appears where they choose and can be edited, moved, resized, restyled in a few colors and deleted.
2. **Given** a group area around several blocks, **When** the user moves it, **Then** the blocks inside move with it and moving a block out of it removes it from the group.
3. **Given** annotations on the canvas, **When** the user reloads or reopens NEXUS in the same browser, **Then** they are restored exactly.
4. **Given** an annotation, **When** it is deleted or edited, **Then** no agent, environment, resource, permission or audit record changes.
5. **Given** a keyboard or screen-reader user, **When** they work with annotations, **Then** they can create, read, edit, move and delete them without a pointer, and the notes' text is available to assistive technology.

---

### User Story 9 - Open a machine or an agent right on the canvas (Priority: P2)

Clicking a machine block opens it beside the canvas: the user sees its screen live — including an agent working on it — and what each agent is doing with its resources right now. They can take control of the machine (the existing take-control) and use it directly, including its own terminal, then hand control back. Clicking an agent block opens its card: identity, model and effort, the resources and machines it can use, its current and recent tasks, and a way to give it a new task and follow it live. The canvas stays visible, so the user never loses their place.

**Why this priority**: It makes the canvas the place where the user both arranges and *operates* NEXUS — seeing an agent act on a machine is the product's core promise.

**Independent Test**: With an agent connected to a running machine, start a task from the agent's card, open the machine and watch the agent's actions live; take control, run a command in the machine's terminal, hand back; close the panel and find the canvas exactly as it was.

**Acceptance Scenarios**:

1. **Given** a running machine, **When** the user opens its block, **Then** a side panel shows its live screen (or the existing screenshot fallback), its operating system and resources, and which agents are using which resource right now.
2. **Given** an agent working on that machine, **When** the panel is open, **Then** the user sees the agent's actions on the screen and its latest steps in plain language, and can jump to the full live monitor.
3. **Given** the machine panel, **When** the user takes control, **Then** they can use the machine (including opening its terminal) exactly as the live monitor allows today, and agent actions on it wait until control is handed back.
4. **Given** an agent block, **When** the user opens it, **Then** its card shows name, model, effort, status, what it can access, current and recent tasks, and lets them give it a task that then appears live on the canvas.
5. **Given** a stopped or failed machine, **When** the user opens it, **Then** the panel says so plainly (with the reason) and offers Start, instead of an empty screen.

---

### User Story 10 - Do everything from the canvas, quickly (Priority: P1)

The canvas is where the person runs NEXUS. Creating a machine, an agent, a resource, a model connection or (once available) an integration takes a click or two right where they are looking, with sensible defaults, and the new block appears there. Drawing a line into empty space offers to create the thing at the other end and connect it in one go. Giving and changing access, deciding which actions ask for approval, starting and stopping machines, giving tasks, approving, watching work, taking control — all happen on the canvas or in panels opened from it. Only what has no natural place on a map lives on separate pages: sign-in, global settings, the full live monitor and execution history, and the audit trail — and each of these is one click from the canvas and returns to it.

**Why this priority**: It is the user's explicit vision ("tudo ali dentro"): an intuitive, single place to build and run the system. It decides how every other story is shaped.

**Independent Test**: Starting from an empty workspace with no model connection, use only the canvas (and panels opened from it) to connect a model, create an agent, create a machine, give the agent access to the machine, set one action to ask for approval, give a task, approve it and watch it — without ever opening a list page.

**Acceptance Scenarios**:

1. **Given** the canvas, **When** the user double-clicks empty space or presses the "+" control, **Then** a small menu offers every kind of thing that can be created, and choosing one asks only for what has no sensible default (e.g. a name) and creates the block at that spot.
2. **Given** an agent block, **When** the user drags its line into empty space, **Then** a menu offers to create a new machine or resource there and, once created, opens the access panel for it.
3. **Given** no model connection exists, **When** the user creates an agent, **Then** they can connect a model right inside that flow and continue, without leaving the canvas.
4. **Given** a machine or resource, **When** the user opens it, **Then** they can choose, per action, whether it asks for approval, with the same effect as the approval policies page.
5. **Given** any management action available on the list pages for agents, machines, resources, model connections, access and approvals, **When** the user looks for it on the canvas, **Then** it is there (on a block, a line, a panel opened from them, or the create menu).
6. **Given** a page that stays outside the canvas (settings, live monitor, history, audit), **When** the user opens it from the canvas and goes back, **Then** they return to the canvas where they left it.

---

### Edge Cases

- Hundreds of blocks and connections: the canvas stays usable (zoom out to overview, hide labels at low zoom, search and fit-to-view).
- Two blocks end up on top of each other, or off-screen after a window resize: there is a "tidy up" and a "fit everything" action.
- The saved arrangement belongs to this browser; opening NEXUS elsewhere shows an automatic first layout, never a blank canvas.
- A block disappears while the user is dragging a line to it or has its panel open: the action ends with a clear message, nothing half-created.
- The real-time connection drops: the canvas says it is out of date and refreshes when it returns; it never shows stale approvals as actionable.
- A connection is created in another tab while the panel is open: the user is told it already exists.
- Very small screens and touch devices: the canvas is usable for viewing and basic actions; the list pages are the fallback for heavier work.
- High-contrast and forced-colors settings, text zoom up to 200%: nothing becomes unreadable or overlaps.
- An asset for a character or sticker fails to load: the screen shows the plain empty state without a hole.
- The user has hundreds of executions or approvals: the canvas shows summaries and counts, not every item.
- Annotations pile up or cover blocks: annotations always sit behind blocks and connections so they can never hide operational information, and a toggle hides them all.
- A very long note or label: it wraps or scrolls inside its own box and never changes the size of other items.
- A group area is deleted: the blocks inside stay exactly where they are.
- Access to a whole machine is granted for several resources and one of them is refused by the platform: the ones already created in that attempt are withdrawn, the user is told which resource failed and why, and no line is drawn.
- A machine's panel is open when the machine stops or is deleted: the live screen ends with a clear message; the panel closes on deletion.
- A quick-created item fails on the platform (e.g. not enough capacity for a machine): the block shows the failure and its reason in place, with retry, edit and delete — never a silent disappearance.
- The user creates something by dragging a line into empty space and then cancels: nothing is created and the line disappears.
- The user holds control of a machine and closes the panel or leaves the canvas: control stays with the user (as today) and the machine block clearly shows "You are in control" with a hand-back action.

## Requirements *(mandatory)*

### Functional Requirements

**Identity and theming**

- **FR-001**: Every screen of the product (sign-in/setup, home, agents, tasks and live monitor, environments, resources, approvals, providers, settings) MUST use one shared visual identity: typeface, icon set, color roles, spacing, corner shapes, shadows and motion.
- **FR-002**: The identity MUST be defined as shared design tokens (color, type, spacing, radius, shadow, motion) so a change in one place restyles the whole product.
- **FR-003**: The product MUST provide light and dark themes that follow the system preference by default, can be switched manually, and remember the choice.
- **FR-004**: The typeface selection MUST include a display face, a UI face and a monospace face, chosen for beauty and legibility, with the choice and reasons documented.
- **FR-005**: Icons MUST come from one coherent set used for navigation, actions and statuses; every icon-only control MUST have an accessible name.
- **FR-006**: Status of any kind MUST always combine text with an icon or shape and MUST NOT rely on color alone.
- **FR-007**: Restyling MUST NOT remove or change any existing behavior, route, shortcut or capability.

**Canvas workspace**

- **FR-008**: The main screen MUST be a pannable, zoomable canvas on which agents, environments and resources are shown as blocks.
- **FR-009**: Each block MUST show the item's name, kind, current status and its few most useful facts, and MUST reflect live changes within 2 seconds.
- **FR-010**: Users MUST be able to move blocks freely; the arrangement MUST persist across reloads and sessions in the same browser.
- **FR-011**: Users MUST be able to create an agent, an environment and a manual resource from the canvas, and to delete items from their blocks, using the same rules and confirmations as the existing pages.
- **FR-012**: The canvas MUST offer search-and-jump, fit-to-view, tidy-up (automatic arrangement) and an overview for large workspaces.
- **FR-013**: New items MUST appear on the canvas automatically, placed without overlapping existing blocks; items removed elsewhere MUST disappear.
- **FR-014**: An empty workspace MUST show a first-run guide that leads to creating a first agent and environment.

**Connections and permissions**

- **FR-015**: Drawing a connection from an agent to a resource MUST open an inline panel to choose capabilities and limits, and confirming MUST create the permission with the same rules, defaults, approval markers and audit as the existing access dialog.
- **FR-016**: Every active permission MUST be visible as a connection labelled with what it allows; the canvas and the access views MUST always agree.
- **FR-017**: Users MUST be able to change a connection's capabilities and limits, and remove it; removal MUST revoke the permission with the same immediate effect, events and audit as today.
- **FR-018**: Invalid connections (no matching tool, unavailable resource, duplicate, no capabilities selected) MUST be refused with a plain explanation, and nothing partial MUST be created.
- **FR-019**: Connections to a resource that becomes unavailable MUST remain but be shown as unavailable; connections to an item that is deleted MUST disappear with it.

**Environments on the canvas**

- **FR-020**: An environment block MUST show live status, status reason when failed, CPU and memory use (or an explicit "unavailable"), exposed resources and which tasks use it.
- **FR-021**: Start, stop, restart, edit and delete MUST be available from the block, and actions that affect running work MUST use the existing confirmation flow listing affected tasks.

**Live work**

- **FR-022**: Agent blocks MUST show the agent's current activity while a task runs, and the resource in use MUST be marked.
- **FR-023**: Pending approvals MUST appear on the canvas within 2 seconds at the agent and resource involved, be visually prominent (attention color and icon, a count when several are pending on the same item, and the same on-screen size at every zoom level including the overview), and be approvable or rejectable there with the same details and masking as the approvals page.
- **FR-024**: Users MUST be able to open any task from the canvas into the live monitor and return to the canvas in the position they left it.

**Accessibility and input**

- **FR-025**: Every canvas capability MUST be operable by keyboard alone, including creating and removing connections, with visible focus and no focus traps.
- **FR-026**: Blocks, connections and live changes MUST be exposed to assistive technology in plain language, and live changes MUST be announced without being disruptive.
- **FR-027**: The list pages for agents, tasks, environments, resources, approvals, providers and settings MUST remain available and complete, reachable from the main navigation, and MUST show the same data as the canvas.
- **FR-028**: Every screen, in both themes, MUST meet the WCAG 2 AA checks used by the project's automated accessibility tests, including contrast, and respect text zoom to 200% and forced-colors settings.
- **FR-029**: All non-essential motion MUST respect the user's reduced-motion preference.

**Personality**

- **FR-030**: Pixel creatures and stickers MUST be used on empty states, first-run guidance, waiting/loading moments and brief success celebrations, and MAY react to hover and poke.
- **FR-031**: Characters and stickers MUST NOT cover or move over operational information, MUST NOT intercept clicks, and MUST NOT appear in the live monitor, timeline or approvals content areas.
- **FR-032**: Users MUST be able to turn personality elements off; when off, nothing is shown in their place and no layout shifts.
- **FR-033**: Only the assets actually used MUST be shipped. Every third-party asset, font, icon set or component this feature adds (not only personality ones) MUST have a permissive license that allows bundling it in the product (MIT, ISC, BSD, Apache-2.0, or SIL OFL 1.1 for fonts), be verified against its official documentation, and be recorded in the project's dependency register with its license.

**Annotations**

- **FR-037**: Users MUST be able to add, edit, move, resize, restyle (a small set of colors) and delete sticky notes, free text, arrows, rectangles and labelled group areas on the canvas.
- **FR-038**: Moving a group area MUST move the blocks inside it; deleting it MUST leave the blocks unchanged.
- **FR-039**: Annotations MUST persist with the arrangement, MUST always be drawn behind blocks and connections, and MUST be hideable all at once.
- **FR-040**: Annotations MUST have no effect on any agent, environment, resource, permission or audit record, and MUST be fully operable by keyboard and exposed to assistive technology.
- **FR-041**: The canvas MUST NOT offer freehand drawing.

**Machines and agents opened from the canvas**

- **FR-042** (refines FR-009 for agents and machines): Agent blocks MUST show name, model, reasoning effort and status; machine blocks MUST show operating system, configured CPU and memory, current utilization (or "unavailable") and the resources the machine offers.
- **FR-043**: Users MUST be able to connect an agent to a whole machine; the panel MUST list the machine's resources with their capabilities, and confirming MUST create one permission per chosen resource using the same rules as single-resource connections. If any of them is refused, those created in the same attempt MUST be withdrawn and nothing drawn.
- **FR-044** (refines FR-016 for machines): All permissions of one agent on one machine MUST be drawn as a single labelled line to that machine; selecting it MUST allow changing or removing access per resource and removing all of it at once.
- **FR-045**: Opening a machine block MUST show, beside the canvas, its live screen (with the existing fallback), its details, and which agents are using which of its resources with their latest steps, and MUST offer the existing take-control / hand-back and a link to the full live monitor.
- **FR-046**: Opening an agent block MUST show its details, its access, its current and recent tasks, and MUST let the user give it a new task and follow it live.
- **FR-047**: Panels opened from the canvas MUST keep the canvas, its position and its selection unchanged when closed.

**Canvas first**

- **FR-048**: Every management action for agents, machines (environments), resources, model connections (providers), access (permissions), approval settings, approvals and tasks MUST be available from the canvas — on a block, a line, the create menu or a panel opened from them. Only these remain separate pages, each reachable in one action from the canvas and returning to it: sign-in/setup, global settings (appearance, personality, retention, monitoring quality, approval expiry), the full live monitor, execution history (and diagnosis once feature 001 delivers it), and the audit trail once feature 001 delivers its page (until then its entry is reserved and hidden). List pages stay available as alternatives (FR-027).
- **FR-049** (refines FR-011 with quick defaults): Creating any kind of block MUST be possible from a create menu opened by a "+" control, by double-clicking empty canvas, or by keyboard, placing the block at that spot; creation forms MUST ask only for what has no sensible default (machine: name pre-filled, default template and a size preset; agent: name and model, with the first working model pre-selected) and keep advanced options one step away.
- **FR-050**: Dragging a line from an agent into empty space MUST offer to create a compatible machine or resource there and then continue into the access panel for it; cancelling MUST create nothing.
- **FR-051**: Model connections (providers) MUST be manageable from the canvas: added, verified, edited and removed from a panel opened from the canvas, and added inline while creating an agent when none exists.
- **FR-052**: Approval settings per resource and action MUST be editable from the machine or resource panel, with the same effect and rules as the existing approval policies.
- **FR-053**: The canvas MUST be built so that new kinds of blocks (integrations, the user's own computer) can be added as blocks with their own resources and connections without changing how existing blocks work; when those platform capabilities are delivered, they MUST appear on the canvas and in the create menu.

**Constraints**

- **FR-034**: The redesign MUST NOT change backend behavior or contracts; the canvas MUST read and write only through the existing public interfaces and live-update channel.
- **FR-035**: The frontend MUST continue to hold no authoritative permission logic: the canvas shows and requests, the platform decides.
- **FR-036**: The research that informs the look (references from modern minimalist AI-tool products) and the typeface, icon and library choices MUST be recorded with sources before implementation begins.

### Key Entities *(include if feature involves data)*

- **Canvas workspace**: the user's visual map of agents, environments and resources, with a viewport (position and zoom) and an arrangement of blocks.
- **Block**: the visual form of one agent, environment or resource; has a position, kind, status and key facts; never a source of truth, only a view.
- **Connection**: the visual form of the active permissions between an agent and a resource, or between an agent and a whole machine (one line for all its resources); carries the allowed capabilities and limits; exists exactly as long as at least one of those permissions does.
- **Machine panel / agent card**: side views opened from a block, showing live state and actions for that machine or agent; views only, never a source of truth.
- **Arrangement**: the remembered positions and viewport of the blocks and annotations for one browser.
- **Annotation**: a purely visual note, text, arrow, rectangle or labelled group area the user adds for their own organization; never connected to the system's data.
- **Design tokens / theme**: the named colors, type, spacing, radii, shadows and motion that define the identity in light and dark.
- **Personality element**: a creature or sticker, where it may appear, how it behaves, and whether the user has it turned on.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In a usability session with at least 8 people, at least 7 describe the product as having a recognizable personality and being pleasant to use, and none describes it as generic.
- **SC-002**: A first-time user, starting from an empty workspace, creates an agent, an environment and the connection that lets the agent use it in under 3 minutes without help, at least 80% of the time.
- **SC-003**: Giving an agent access to a resource takes at most 3 deliberate actions on the canvas (start the line, choose capabilities, confirm), and removing access takes at most 2.
- **SC-004**: 100% of the capabilities of the canvas can be completed with the keyboard alone, verified by an end-to-end test of each scenario in Stories 2–5.
- **SC-005**: Automated accessibility checks report zero violations on every screen, in both themes, and every screen remains usable at 200% text zoom.
- **SC-006**: Changes made elsewhere (new item, status change, approval request, permission change) appear on the canvas within 2 seconds in at least 95% of cases.
- **SC-007**: Dragging blocks and panning/zooming stay smooth (no visible stutter) with a workspace of 100 blocks and 200 connections on the project's reference machine.
- **SC-008**: 100% of previously available actions and pages remain available and behave as before, verified by the existing end-to-end scenarios (V1–V5) passing unchanged in outcome.
- **SC-009**: With reduced motion preferred or personality turned off, no decorative movement or character appears anywhere (100% of screens).
- **SC-010**: A saved arrangement is restored exactly after a reload in 100% of cases, and a workspace opened in a new browser is automatically arranged with no overlapping blocks.
- **SC-011**: The first view of the main screen is usable (blocks visible and interactive) within 2 seconds on the reference machine with 3 agents, 2 environments and their resources.
- **SC-012**: A user can add a sticky note, a text label and a group area around chosen blocks in under 1 minute, and 100% of annotations are restored after a reload.
- **SC-013**: From the canvas alone, a user can give an agent access to a whole machine in at most 3 deliberate actions, and open that machine to watch the agent working in at most 1 more.
- **SC-014**: Starting from an empty workspace with no model connection, a user connects a model, creates an agent and a machine, connects them and gives a task using only the canvas and panels opened from it, without visiting any list page, in under 5 minutes, at least 80% of the time.
- **SC-015**: Each kind of block can be created in at most 3 deliberate actions when defaults are accepted, and 100% of the management actions listed in FR-048 are reachable from the canvas (verified by an inventory check against the list pages).

## Assumptions

- This feature is frontend-only. The arrangement of blocks is stored in the user's browser (not on the server), so it is not shared across browsers or machines; the platform's settings are not extended.
- The existing public REST and live-update interfaces already expose everything the canvas needs (agents, environments, resources, permissions, approvals, task activity); if a gap is found during planning it is listed and decided explicitly rather than silently adding backend changes.
- The product stays a single-user, local-first web app in English; translations are out of scope.
- The two personality libraries named by the user (Piixpal pixel creatures and Stick It Up stickers) are the primary source of character; both are MIT licensed and already approved in the project constitution. Their official documentation, AI-oriented docs and any official MCP server or skill are consulted before use, and nothing is assumed about their interfaces.
- Annotations are a lightweight whiteboard layer (notes, text, arrows, rectangles, group areas) stored in the browser with the arrangement; freehand pencil drawing and image uploads are out of scope.
- Because the sticker package is very large, only the individual stickers used are included in what users download.
- References for the look come from modern, minimalist AI-tool products and are researched as the first planning step; the typeface and icon set are chosen then, with sources, favouring open licenses that can be bundled locally (no external font or icon service at runtime).
- Mobile phones are a viewing-and-basic-actions target for the canvas; desktop and laptop browsers are the primary target.
- Integrations (MCP tools) and access to the user's own computer are not yet built by the platform (feature 001, Stories 9 and 8). This feature prepares the canvas for them (FR-053) and reserves their place in the create menu; they become creatable on the canvas when those stories are delivered, which will build them canvas-first.
- The canvas takes over the "see everything at a glance" role of the dashboard planned in feature 001 (Story 7); that story is to be reconciled with the canvas when feature 001 resumes.
- Talking to an agent in a real multi-message conversation needs new platform capabilities and is delivered as a separate feature (003 — agent conversations). In this feature the agent card gives tasks and follows them live, and reserves the place where the conversation will appear.
- Using a machine's terminal is done through the machine's own screen with the existing take-control; a separate web terminal is out of scope.
- Disk size is not shown for machines because the platform does not report it today.
- The redesign takes priority over the remaining user stories of feature 001 (US6 onward), which resume afterwards and will adopt the new identity as they are built.
- The project constitution's frontend rules apply in full: official-source verification for third-party UI libraries, shared design tokens, purposeful and reduced-motion-aware animation, accessibility, and decorative elements that never compromise operational information.
