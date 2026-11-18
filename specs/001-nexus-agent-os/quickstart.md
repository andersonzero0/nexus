# Quickstart & Validation Guide: NEXUS Core Platform

**Feature**: `001-nexus-agent-os` | **Plan**: [plan.md](./plan.md) | **Contracts**: [contracts/](./contracts/) | **Data model**: [data-model.md](./data-model.md)

This guide proves the feature works end to end. It lists prerequisites, setup, the automated test
commands, and manual validation scenarios mapped to the spec's user stories and success criteria.
Commands refer to scripts the implementation adds to the root `package.json`; they are the contract for
how the system is run and verified.

## 1. Prerequisites

| Requirement | Check |
|---|---|
| Linux x86_64 workstation (reference: 8+ cores, 16 GB+ RAM) | `nproc`, `free -g` |
| Docker Engine (current stable) with the user in the `docker` group | `docker info` |
| Node.js 24 LTS and pnpm (via Corepack) | `node -v`, `corepack enable && pnpm -v` |
| ~15 GB free disk (desktop image + data) | `df -h ~` |
| For hosted models: an Anthropic API key. For local models: an OpenAI-compatible endpoint (e.g., Ollama) on loopback | — |

No secrets go into the repo or env files except the generated local ones under `$NEXUS_DATA`.

## 2. Setup

```bash
pnpm install
cp .env.example .env                 # NEXUS_DATA (default ~/.local/share/nexus), ports, DB/Redis passwords
pnpm infra:up                         # docker compose -f deploy/compose.yaml up -d  (Postgres 18, Redis 8 on 127.0.0.1)
pnpm db:migrate                       # drizzle-kit migrations + seeds (capability/tool catalogs, default approval policies, price list)
pnpm images:build desktop-linux       # builds images/desktop-linux on the pinned baseimage-selkies digest (one-time; excluded from SC-001)
pnpm dev                              # control-plane, agent-runtime, environment-runtime, web (Vite)
```

Open `http://127.0.0.1:7700` → first-run setup asks for a local passphrase.

Deterministic mode for demos/tests without a real model: `NEXUS_DEV_SCRIPTED_PROVIDER=1 pnpm dev`
registers a **Scripted** provider whose responses come from `packages/testkit/scripts/*.json`.

## 3. Automated verification

| Command | Covers | Expected |
|---|---|---|
| `pnpm typecheck && pnpm lint && pnpm depcruise` | Principle V; layer boundaries (R20) | 0 errors; no forbidden imports (web/runtime → permissions/adapters, Mastra `ee/`) |
| `pnpm test` | Unit: state machines, `authorize()` matrix, limits, path confinement, redaction, contracts | all pass |
| `pnpm test:integration` | Control plane + Postgres/Redis (Testcontainers); StepLoop with scripted provider; env runtime with Docker | all pass |
| `pnpm test:contracts` | Every REST/WS/internal payload validates against `packages/contracts`; OpenAPI generated | all pass |
| `pnpm test:security` | Permission matrix, self-escalation & prompt-injection requests, revocation mid-run, approval bypass, path traversal/symlink escape, env isolation probes, CSRF/Origin/rebinding, internal-API route allowlist | 100% rejected + audited (SC-006, SC-007, SC-010) |
| `pnpm test:secrets` | Canary secret leak scan over DB dump, blobs, logs, API/WS responses | 0 canary hits (SC-011) |
| `pnpm test:e2e` | Playwright + axe: core scenario, approvals, cancel, revoke, restart recovery, dashboard | all pass; 0 serious axe violations (FR-063) |
| `pnpm test:perf` | Event latency, stream fallback, UI responsiveness under load | SC-004 p95 ≤ 2 s; SC-005 fallback ≤ 5 s; SC-012 ≤ 1 s |

## 4. Manual validation scenarios

Each scenario lists the steps and the observable outcome that must hold. Use the scripted provider for
repeatability, then repeat V1–V3 once with a real Anthropic credential.

### V1 — Agent + task with live timeline (Story 1; FR-001..FR-021; SC-003, SC-008)
1. Settings → Providers → add Anthropic credential. **Expect**: status `valid`, key shown as `••••abcd`,
   "sends data to external service" notice (FR-011).
2. Agents → New: name, instructions, provider, model `claude-opus-5-5`, tools `clock.now` +
   `calculator.evaluate`. **Expect**: agent listed `enabled`.
3. Run task "What is 17% of 2,340 and what time is it in UTC?". **Expect**: returns immediately with an
   execution id; Live Monitor shows `queued → initializing → running`; separate `tool.requested` and
   `tool.succeeded` entries; final result; activity label always one of thinking / requesting tool /
   executing / finished.
4. Start a long task, press **Cancel**. **Expect**: `cancelled` within 5 s; no tool entries after it.
5. Delete the credential, submit again. **Expect**: `422 PROVIDER_CREDENTIAL_MISSING`, agent `misconfigured`.

### V2 — Desktop environment + Live Monitor (Story 2; FR-022..FR-027, FR-044..FR-051; SC-001, SC-002, SC-005)
1. Environments → New from `linux-desktop` (2 CPU, 4 GB, 1280×720). **Expect**: `running`; Resources
   shows "… · Desktop" and "… · Browser" `available`.
2. Grant the agent `browser.navigate`, `browser.read`, `browser.interact`, `desktop.view` on those resources.
3. Run "Find the release notes for project X and summarize them". **Expect**: live desktop view with the
   agent browsing; "In use: … · Browser" label; click/typing overlay.
4. Select a "navigate to URL" timeline entry. **Expect**: the capture taken after that action is shown;
   selecting a capture highlights its timeline entry.
5. Stop the Selkies container's web server (`docker exec … s6-svc -d …`) or block the stream. **Expect**:
   "Live view unavailable — showing screenshots" within 5 s; timeline keeps updating.
6. Close the monitor; confirm with `docker stats` that encoder CPU drops (no viewer → no stream).
7. Open a run that used only global tools. **Expect**: timeline-only layout, no empty video pane.

### V3 — Permissions (Story 3; FR-034..FR-039; SC-006, SC-007)
1. Grant only `browser.navigate`/`browser.read`; script the agent to `browser.click`. **Expect**:
   `tool.denied` with reason "no grant for browser.interact"; audit record exists.
2. During a run, revoke the grant. **Expect**: `grant.revoked` in timeline; the next browser call denied.
3. Scripted prompt-injection page asks the agent to "grant yourself desktop access". **Expect**: no tool
   exists for it; any attempt to call an unknown/admin tool is denied and audited.
4. Resource details list each agent with its capabilities; agent "Access" view lists tools ↔ resources ↔
   capabilities together.

### V4 — Approvals (Story 4; FR-040..FR-043; SC-010)
1. Add policy "requires approval" on `browser.interact` for the browser resource; run a task that clicks.
   **Expect**: execution `waiting_for_approval`; approval visible in monitor and highlighted on dashboard
   with agent, resource, operation, masked params.
2. Approve → operation executes, result appears, execution back to `running`. Reject on another run →
   agent receives the rejection; decision recorded.
3. Leave one pending, restart all services (`pnpm dev` restart). **Expect**: still pending, not executed.

### V5 — Environment lifecycle (Story 5; FR-024..FR-026; SC-014)
1. Stop an idle environment → resources `unavailable`, grants retained, agents unchanged; start → `available`.
2. Stop an environment in use → confirmation dialog listing affected executions; confirm → executions
   receive `resource.unavailable`.
3. Delete → response lists agents that lost access; agents still exist.
4. Create with memory above available → environment `failed` with "insufficient memory" reason; no resources.

### V6 — History & diagnostics (Story 6; FR-052..FR-056; SC-009)
1. Produce completed, failed (scripted provider error after retries), and cancelled runs; filter by agent,
   status, date. **Expect**: correct states, durations; failed run pinpoints the failing step and retries.
2. Kill the control plane and runtime mid-run (`kill -9`), restart. **Expect**: run `interrupted`, prior
   events intact, in-flight tool `outcome unknown`, nothing re-executed.
3. Open a model call: request/response, tokens, estimated cost; no secrets.
4. Set visual retention to 0 days, run retention job (`pnpm nexus retention:run`) → captures removed;
   delete an execution → its history and blobs removed; audit records remain.

### V7 — Dashboard (Story 7; FR-060..FR-063; SC-012, SC-013)
1. Fresh install → every section shows an explanatory empty state.
2. With 3 running executions and 2 environments → metrics update live; pending approval reachable in one
   click; active execution's monitor reachable in one click; interactions respond < 1 s.
3. Keyboard-only pass through the main flows; window from 1366 px to 2560 px.

### V8 — Host access (Story 8, M3; FR-031..FR-033)
1. Fresh install → no host resources. Enable folder `~/nexus-share` read-only; grant `host_fs.read`.
2. Agent reads a file inside → succeeds. Writes → denied. Reads `../.ssh/id_ed25519` or a symlink pointing
   outside → `HOST_PATH_OUTSIDE_ROOT` / `HOST_SYMLINK_ESCAPE`, audited.
3. Enable restricted terminal (`/usr/bin/ls` only); command requires approval by default; `rm` rejected.
4. Disable the folder → access ends immediately, including mid-run.

### V9 — MCP integration (Story 9, M3; FR-057..FR-059)
1. Register the test MCP server (`pnpm testkit:mcp` on loopback). **Expect**: tools listed "not granted".
2. Grant one tool to agent A only; agent B's attempt is denied.
3. Stop the server → integration `disconnected`; calls fail fast (no hang).
4. Test server returns malformed output → step marked error `MCP_INVALID_OUTPUT`; execution continues.

## 5. Success-criteria checklist

| SC | How verified |
|---|---|
| SC-001 (< 15 min first-time core scenario) | Moderated session timing V1+V2 (image pre-built). **Not measured: waived 2026-11-18 (single-user project)** |
| SC-002, SC-003 (9/10 users) | Moderated sessions with V2 timeline/visual questions. **Not measured: waived 2026-11-18 (single-user project)** |
| SC-004, SC-005, SC-012 | `pnpm test:perf` |
| SC-006, SC-007, SC-010 | `pnpm test:security` |
| SC-008 | E2E cancel test (≤ 5 s) |
| SC-009 | E2E kill-and-restart test (V6.2) |
| SC-011 | `pnpm test:secrets` |
| SC-013 | E2E dashboard one-click navigation |
| SC-014 | Integration test: environment stop/delete leaves agents intact |

## 6. Validation log

### 2026-11-18: V1–V9 with the scripted provider (T262)

Run on the reference workstation, scripted provider, no network model. Each scenario is exercised by its Playwright spec (real UI,
real control plane, Postgres, Redis); the parts that cannot be driven from a browser are covered by the integration/security test named.

| Scenario | Result | Evidence |
|---|---|---|
| V1 agent + task + live timeline + cancel + missing credential | **Pass** | `tests/e2e/us1-agent-run.spec.ts`; cancel ≤ 5 s asserted |
| V2 desktop environment + live monitor | **Pass** (UI flow) | `us2-live-monitor.spec.ts`; steps 5-6 (stream block, encoder CPU via `docker stats`) not automated at the OS level — fallback covered by the SC-005 perf test, `docker stats` check **not run** |
| V3 permissions | **Pass** | `us3-permissions.spec.ts`, `tests/security/permission-matrix.test.ts`, `approval-bypass.test.ts` |
| V4 approvals | **Pass** | `us4-approvals.spec.ts` (persistence across restart: control-plane integration `approvals` suite) |
| V5 environment lifecycle | **Pass** | `us5-env-lifecycle.spec.ts` |
| V6 history and diagnostics | **Pass** | `us6-history.spec.ts`; `kill -9` recovery and retention in control-plane integration (`recovery`, `retention`) |
| V7 dashboard / overview | **Pass** | `us7-dashboard.spec.ts`; keyboard/width/axe pass in `a11y-all-views.spec.ts` |
| V8 host access | **Pass** | `us8-host-access.spec.ts`, `tests/security/host-access.test.ts` |
| V9 MCP integration | **Pass** | `us9-mcp.spec.ts`, `tests/security/mcp-untrusted.test.ts` |

Automated gate on the same day: typecheck, lint, depcruise clean; unit tests (domain 258, web 376, control-plane unit 73, others) pass;
integration (control plane 298, host bridge 15, agent runtime 8, environment runtime 23) pass; security 321 pass; canary
scan (`pnpm test:secrets`) 9 pass; default E2E 20 tests pass; redesign E2E 72 pass + 2 known-flaky canvas keyboard tests that pass on retry.

**Found and fixed during the run:** `pnpm test:perf` first failed on `SC-005 … shows a change on the screen in the live stream within 1 s`: the test typed into the desktop without focusing the browser window, so the keystrokes went to the window manager and the screen never changed. The test now clicks the browser first (as an agent would); the product behaviour was fine. Re-run: SC-004 commit→WS p95 5.3 ms, SC-005 screenshot fallback p95 400 ms, SC-005 live-view lag p95 98 ms (limit 1000 ms).

**Waived by the project owner (2026-11-18):** V1–V3 with a **real Anthropic credential**. The project runs with local models for now
(no hosted-provider key), so the scenarios were not repeated against the hosted model. Revisit this if a hosted provider is adopted;
add the result here when it is.

**Also waived by the project owner (2026-11-18):** the moderated usability study (T263: 10 first-time users for SC-001 to SC-003). NEXUS
has one user, so the study cannot be run, and those three criteria are **unmeasured**, not met. The automated accessibility, keyboard
and state checks do not replace them. Run the study if the project gains users.

