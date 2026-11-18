# Contract: Backend Interfaces Used by the Redesign (read/write, unchanged)

**Constraint**: FR-034 — no backend behavior or contract changes. FR-035 — the canvas shows and requests;
the platform decides. All endpoints below already exist (`specs/001-nexus-agent-os/contracts/rest-api.md`,
`websocket-protocol.md`) and are reached only through `apps/web/src/shared/api/client.ts` and
`apps/web/src/shared/ws/client.ts`.

## REST

| Canvas need | Call | Notes |
|---|---|---|
| Agent blocks | `GET /agents` | refetch every 1 s while canvas visible (gap G1a; 1 s so SC-006 holds) |
| Agent tool check before connect | `GET /agents/:id` (`toolKeys`), `GET /tools` (`resourceType`) | client pre-check only (R9) |
| Agent facts / card | `GET /agents/:id` (`modelId`, `modelSettings.effort`, status), `GET /agents/:id/access`, `GET /executions?agentId=` | agent card (FR-042, FR-046); the detail is **not** polled: it is fetched once per agent and refetched only when that agent's `updatedAt` in the polled `GET /agents` summary changes (query key includes `updatedAt`) |
| Give a task from the card | `POST /agents/:id/executions` | existing run-task form |
| Machine OS | `GET /environment-templates` (`name`, `manifest.image.base`) | FR-042 |
| Machine live screen | `POST /environments/:id/stream/session {mode:"view"}`, `GET/WS /environments/:id/stream/**`, `GET /environments/:id/stream/status`, `GET /environments/:id/screenshot` | one stream at a time (machine panel only); block shows a static screenshot ≤ every 30 s |
| Take control / hand back | `POST /resources/:id/control`, `DELETE /resources/:id/control`, `POST /environments/:id/stream/session {mode:"control"}` | existing FR-048/049 flow; the user's terminal = the desktop's terminal app |
| Agent steps on a machine | WS `execution:<id>` (backfill + live) for the machine's active executions | last ~5 steps in the panel |
| Create / delete agent | `POST /agents`, `DELETE /agents/:id` | existing forms and confirmations reused |
| Environment blocks | `GET /environments`, `GET /environments/:id` | detail for ports, utilization, active executions |
| Environment actions | `POST /environments`, `POST /environments/:id/{start,stop,restart}?confirmToken`, `PATCH /environments/:id`, `DELETE /environments/:id?confirmToken` | `409 CONFIRMATION_REQUIRED` ⇒ existing confirm dialog listing affected executions (FR-021) |
| Templates | `GET /environment-templates` | create-environment form |
| Resource blocks/ports | `GET /resources`, `GET /resources/:id` | |
| Manual resource | `POST /resources`, `DELETE /resources/:id?confirmToken` | existing manual form |
| Connections | `GET /grants?active=true` | refetch every 1 s while canvas visible (gap G1b) + on `agentCount` change + on reconnect |
| Create connection | `POST /grants` `{ agentId, targetKind: "resource", resourceId, capabilities, restrictions? }` | edge drawn only after `201`; whole machine = one call per chosen resource, sequential, compensated with `DELETE` on failure (R9b) |
| Change connection | `PATCH /grants/:id` | returns a new grant id; connection key is the agent/resource pair |
| Remove connection | `DELETE /grants/:id` | immediate revocation (FR-017); undo = new `POST /grants` |
| Approval policy markers | `GET /approval-policies` | "asks for approval" marker in the panel |
| Approval settings per resource | `POST /approval-policies {resourceId, capabilityKey, requiresApproval, expiryS?}`, `PATCH/DELETE /approval-policies/:id` | machine/resource panel "Approvals" tab (FR-052) |
| Model connections | `GET/POST/PATCH/DELETE /providers`, `POST /providers/:id/verify`, `GET /providers/:id/models` | models panel; inline in agent quick create (FR-051) |
| Agent edit / enable / disable / memory | `PATCH /agents/:id`, `POST /agents/:id/{enable,disable}`, `GET/DELETE /agents/:id/memory` | agent card |
| Machine logs | `GET /environments/:id/logs` | machine panel |
| Full inventory | see [canvas-inventory.md](./canvas-inventory.md) | SC-015 |
| Live activity / in-use | `GET /executions` (list, live from the `executions` topic), `GET /executions/:id` (`pendingApprovals`, pause fields) and `GET /executions/:id/events` for each non-terminal execution, debounced 250 ms; held resources = `resource.acquired` minus `resource.released`, plus resources of the execution's pending approvals | gap G2 (the 001 backend's `activeResourceId` is always `null`) |
| Approvals | `GET /approvals?status=pending`, `POST /approvals/:id/{approve,reject}` | same card and masking as the approvals page |
| Open task | route `/executions/$executionId` | return link restores canvas viewport |

## WebSocket topics (one connection, multiplexed)

| Topic | Events used | Effect on canvas |
|---|---|---|
| `environments` | snapshot, `environment.changed`, `environment.utilization`, `environment.removed`, `template.image_progress` | block status/facts; removal drops block, ports, connections |
| `resources` | snapshot, `resource.changed`, `resource.removed`, `resource.control_changed` | ports/blocks; `agentCount` change ⇒ grants refetch |
| `executions` | snapshot, `execution.summary_changed` | agent activity; non-terminal ⇒ detail refetch for `activeResourceId` |
| `approvals` | snapshot, `approval.requested`, `approval.decided` | approval pins (≤ 2 s, FR-023) |

Client change (frontend-only): `NexusWs.subscribe(topic, handler)` supports **multiple handlers per topic**
with reference counting; one `subscribe` frame per topic on the wire; `unsubscribe` sent when the last handler
leaves; reconnect re-subscribes each topic once. Wire protocol unchanged.

## Same-browser sync

`BroadcastChannel("nexus.sync")` message: `{ type: "invalidate", keys: QueryKey[] }`, posted after every
successful mutation; receivers invalidate those TanStack Query keys. Messages are validated with Zod and
ignored if malformed. Never carries data, only keys.

## Recorded gaps (decided, not patched)

| Id | Gap | Decision |
|---|---|---|
| G1a | No live channel for agent create/update/delete | cache update + BroadcastChannel + 1 s visible-only poll |
| G1b | No live event for grant create/update | same as G1a + `agentCount` diff + reconnect refetch |
| G2 | `ExecutionSummary` lacks `activeResourceId` | debounced `GET /executions/:id` for non-terminal executions |
| G3 | Topics are not owner-scoped (known 001 item) | no impact: single local user; unchanged |
| G4 | No bulk grant endpoint for whole-machine access | sequential `POST /grants` + compensating `DELETE` (R9b) |
| G5 | No multi-message conversation with an agent | out of scope: feature 003 (agent conversations, backend); the agent card reserves the area |
| G6 | No user web terminal; no disk size reported | terminal via take-control on the live screen (user decision); disk not shown |

A later backend feature may add `agents`/`grants` topics; the canvas data layer isolates polling in one hook
(`use-workspace-data.ts`) so the switch is local.
