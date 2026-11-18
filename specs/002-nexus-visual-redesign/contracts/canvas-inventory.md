# Contract: Canvas Inventory — what lives on the canvas, what stays outside (FR-048, SC-015)

**Rule**: every management action exists on the canvas (block, line, create menu, or a panel opened from
them). This table is the checklist for the SC-015 inventory test (`tests/e2e/redesign/inventory.spec.ts`):
each row is exercised from the canvas without visiting a list page. List pages keep working (FR-027).

## On the canvas

| Area | Action | Where on the canvas | Endpoint (existing) |
|---|---|---|---|
| Model connections | add, verify, edit, remove, refresh models, set pricing | **Models panel** (toolbar "Models" / create menu "Model connection"); inline "Connect a model" step in agent creation | `GET/POST/PATCH/DELETE /providers`, `POST /providers/:id/verify`, `GET /providers/:id/models`, `PATCH …/pricing` |
| Agents | create (quick), edit (all fields), enable, disable (cancel/let finish), delete (with history option) | create menu; agent block menu; agent card | `POST/PATCH/DELETE /agents`, `POST /agents/:id/{enable,disable}` |
| Agents | memory view/clear/delete item | agent card → Memory tab | `GET/DELETE /agents/:id/memory[/:itemId]` |
| Agents | give a task, cancel/pause/resume its execution | agent card (current tasks); agent block activity line menu (⋯) | `POST /agents/:id/executions`, `POST /executions/:id/{cancel,pause,resume}` |
| Machines | create (quick: name + preset), prepare template image | create menu; drag-line-to-empty | `POST /environments`, `POST /environment-templates/:id/prepare` |
| Machines | start, stop, restart, edit, delete (confirmations) | machine block; machine panel | `/environments/:id/*` |
| Machines | live screen, take/hand back control, logs, utilization | machine panel (tabs: Screen, Activity, Logs, Approvals settings) | stream session, `/resources/:id/control`, `/environments/:id/{logs,stats}` |
| Resources | add manual terminal/filesystem to a machine; edit; delete | machine block "Add resource"; machine panel → Details (resource list: Edit / Delete on manual ones); create menu | `POST/PATCH/DELETE /resources` |
| Resources | take control of a desktop | machine panel → Screen tab ("Take control" / "Hand back"); the machine block shows "You are in control" with a hand-back action | `POST/DELETE /resources/:id/control` |
| Access | grant (resource or whole machine), change, remove, undo | lines + connect/connection panels; keyboard `C`; the outline; agent card lists what the agent can use | `/grants` |
| Approval settings | per resource × action "asks approval" + expiry override; reset to default | machine/resource panel → "Approvals" tab | `GET/POST/PATCH/DELETE /approval-policies` (resource-specific) |
| Approvals | approve / reject with note | approval pins; agent card ("Waiting for you" section: the agent's pending approvals); machine panel (Activity tab: pending approvals on this machine's resources) — all render the existing `ApprovalCard` | `POST /approvals/:id/{approve,reject}` |
| Overview | counts (running tasks, pending approvals, machines up) | canvas status strip (top) | existing queries/topics |
| Annotations | notes, text, arrows, rectangles, groups | toolbar; create menu | local only |
| Future: Integrations (001 US9) | add MCP integration, enable tools, connect agent → tool | **reserved** block kind `integration` (tools as ports) + create-menu entry shown when the platform exposes `/integrations` | `/integrations` (when delivered) |
| Future: This computer (001 US8) | share folder, allowed terminal | **reserved** block kind `host` (folders/terminal as ports) | `/host` (when delivered) |

## Outside the canvas (separate pages; one action from the canvas, "Back to workspace" returns)

| Page | Why it stays outside |
|---|---|
| Sign-in / first setup | precedes the workspace |
| Settings (appearance, personality, retention, monitoring quality, approval expiry default, model capture) | global preferences, not things on the map |
| Full live monitor `/executions/$id` | dense timeline + large screen; the machine panel is the compact version |
| Execution history `/executions` (today); diagnosis added by 001 US6 | long tabular history and step inspection |
| Audit trail — **when delivered** by feature 001 (no page exists today) | compliance record, tabular; the canvas toolbar reserves its entry (hidden until the route exists) |
| Global approval policy defaults (type-wide) | not tied to one block; the per-resource part is on the canvas |

## Quick-create defaults (FR-049, SC-015 ≤ 3 actions)

| Kind | Asked | Defaulted (editable later) | Actions with defaults |
|---|---|---|---|
| Agent | name; model (pre-selected: first `valid` provider's default model) | instructions (short default), memory mode, limits, tools = those matching existing resource types | `+` → Agent → type name + Enter (3) |
| Machine | — (name pre-filled "Machine N") | template `linux-desktop`, size preset **Medium** (2 CPU / 4096 MB, clamped to manifest + host capacity), default resolution, start now | `+` → Machine → Create (3) |
| Manual resource | type (terminal/filesystem) | name, bound to the machine it was created from | port menu → Add → type (3) |
| Model connection | kind; base URL (prefilled `http://127.0.0.1:11434/v1` for local) or secret | label | `+` → Model → Save (3) |
| Note / text / group | — | placed at pointer, editing starts | `N` / `+` → Note (1–2) |

Agent defaults never grant access: tools set on the agent are capabilities it *may* request; permissions are
still only the lines the user draws (Principle VIII).
