# ADR-0001: Process topology, trust boundaries, and threat model

- **Status**: Accepted (2026-11-16)
- **Source**: research R1; constitution Principles I, III
- **Supersedes**: none

## Context
NEXUS runs autonomous agents whose reasoning output is untrusted. The constitution mandates separate
frontend, control plane, agent runtime, environment runtime, adapters, host bridge, and observability layers,
and forbids exposing the Docker socket to agents or environments.

## Decision
A pnpm monorepo producing local runtime units:

| Unit | Runs as | Privileges / reachability |
|---|---|---|
| `apps/web` | SPA (Vite in dev) | Browser only; REST + WebSocket to the control plane |
| `apps/control-plane` | Host process (NestJS) | Listens on `127.0.0.1` only; owns the Postgres schema, blob store and master key; the only caller of resource adapters |
| `apps/agent-runtime` | Host process (Node worker) | No inbound port, no DB credentials, no Docker access; BullMQ jobs + control-plane internal API with an execution-scoped token |
| `apps/environment-runtime` | Host process (Node) | The only holder of the Docker socket; reachable only via a `0600` Unix socket + token held by the control plane |
| `images/desktop-linux` (+ `env-agent`) | Container per environment | Own bridge network; no Docker socket, no host mounts, no published ports, no route to NEXUS services |
| `apps/host-bridge` (M3) | Host process | Exposes only user-enabled capabilities; `0600` Unix socket |
| Postgres 18, Redis 8 | Docker Compose | Published on `127.0.0.1` only, password protected, `nexus-core` network no environment joins |

Resource adapters are a module inside the control plane behind the `ResourceAdapter` contract; the caller of an
adapter must be the authorizer (ADR-0007). Layer boundaries are enforced in CI by dependency-cruiser (R20).

## Threat model
NEXUS processes run under the user's OS account and are trusted code. **Untrusted**: model output; content the
agent reads (web pages, files, tool/MCP output); environment containers; other local programs and network peers.
Controls: loopback binding + local passphrase + CSRF/Origin/Host checks; default-deny authorization re-evaluated
on every operation; secrets encrypted at rest and redacted everywhere; container isolation invariants; audit log.

## Consequences
- A manipulated reasoning loop can only *request* actions; the control plane authorizes and executes them.
- Docker-socket privilege is confined to a small process with no browser-facing surface.
- Containerizing NEXUS's own services for distribution is deferred to a later ADR.

## Alternatives rejected
Single NestJS process with in-process agent loop and Docker access (merges every privilege into the browser-facing
process); adapters as a separate service (no security gain); all services containerized from day one (complicates
host access and loopback binding).

## Threat-model review at the M3 close (T261, 2026-11-18)

Reviewed against the shipped code (not the plan) after US1-US9. Each invariant lists what enforces it and the test that fails
if it breaks.

| Invariant | Evidence | Verified by |
|---|---|---|
| No agent-reachable path changes permissions, policies or configuration | The tool catalog has no tool that touches grants, approval policies, agents, providers, resources or settings (`memory.*` only stores agent memory). The runtime's internal API is an exact route allowlist on a `0600` socket in a `0700` directory; probes for grants/policies/agents/providers/environments/resources/settings answer 404/405 with a valid execution token. MCP tool descriptions and results are data: they never create a grant or policy | `tests/security/internal-api-allowlist.test.ts`, `approval-bypass.test.ts`, `mcp-untrusted.test.ts`, `permission-matrix.test.ts` |
| The Docker socket is confined to the environment runtime | `dockerode`/`docker.sock` appear only under `apps/environment-runtime`; the container spec mounts only its own config volume, runs `CapDrop: ALL` + a short add-list, `no-new-privileges`, `Privileged: false`; no field of the HTTP API reaches `HostConfig` | grep of the repo (no other importer), `.dependency-cruiser.cjs`, `tests/security/env-isolation.test.ts` |
| Environments publish no ports and cannot reach NEXUS services | `ExposedPorts`/`PortBindings` are never set, `PublishAllPorts: false`, one bridge network per environment | `tests/security/env-isolation.test.ts` (probes from inside containers) |
| `Host`/`Origin`/CSRF enforced, sessions required | Guard runs before authentication; every mutating route of every group (M1-M3) and every readable group is in the test matrix; WebSocket upgrades are authenticated (close 4401) and origin-checked (4403) | `tests/security/csrf-origin.test.ts` (187 cases) |
| Every listener is loopback or a `0600` Unix socket | Control plane binds `127.0.0.1`; environment runtime, host bridge and internal API use `0600` Unix sockets with bearer tokens; Postgres and Redis publish on `127.0.0.1` with passwords | `listen(` call sites, `deploy/compose.yaml`, `tests/security/internal-api-allowlist.test.ts` |
| Host access is opt-in, confined and revocable | Empty capability set at start; paths resolved fd-relative (no symlink/hardlink escape); terminal = exact executable + argument pattern, no shell; revocation kills the running command | `tests/security/host-access.test.ts`, `apps/host-bridge` integration tests |
| Secrets never leave the trust boundary | Encrypted at rest; registered with the redactor; scanned in the database, blobs, logs, REST, WebSocket **and OTLP exports** for the provider key, passphrase, three environment secrets, MCP bearer token and bridge token | `pnpm test:secrets` (`tests/security/secret-canary.test.ts`) |

### Findings fixed during the review

- **Host terminal "restricted" mode was bypassable** (found by the security review of commit 91f7261). The denylist of
  program-launching programs was incomplete (`find -exec`, `awk`, `sed`, `tar`, `make`, editors, `ssh`, ...). Now: the list is
  extended; programs whose subcommands or configuration run code (`git`, package managers, interpreters) need an argument
  pattern; an entry **without** a pattern accepts plain operands only (any argument starting with `-` is refused, in the
  authorizer and again in the bridge); the child gets an empty private `HOME`, `GIT_CONFIG_NOSYSTEM`/`GIT_CONFIG_GLOBAL=/dev/null`
  and command-scope git settings that switch off `core.fsmonitor`, `core.hooksPath` and the pager.
- Route-coverage gap: the CSRF/Origin/auth matrix only listed M1 and part of M2 routes; it now covers every mutating route
  group and every readable group, plus unauthenticated WebSocket subscriptions.

- **Follow-up from the automated review of commit 4cc99ed:** (1) a deny-list can never list every launcher, so an enabled
  command now needs an argument pattern unless it is on a short operands-only list of read/print programs (`ls`, `cat`,
  `echo`, `pwd`, `head`, `tail`, `wc`, ...); the deny-list also gained `time`, `run-parts`, `sqlite3`, `m4`, `java`, `pwsh`,
  `xdg-open`, ... and the dynamic loader by name prefix (`ld-linux*`, `ld.so`); (2) git is run with command-scope overrides for
  every program-launching key (`core.fsmonitor`, `core.hooksPath`, `core.pager`, `core.editor`, `core.sshCommand`,
  `credential.helper`, `gpg.*.program`, `diff.external`, every `protocol.<name>.allow`, `core.askPass`, `core.gitProxy`;
  `GIT_ALLOW_PROTOCOL=none`, `GIT_ASKPASS`/`SSH_ASKPASS=/bin/false`). Keys with a wildcard in their name (`remote.<name>.uploadpack`,
  `merge.<driver>.driver`, `filter.<name>.*`) cannot be pinned this way: they are residual risks below, so enable `git` only
  with a pattern that excludes network and merge subcommands (`status|log|diff|show`).

### Residual risks (accepted, documented)

1. **Combining capabilities can widen what a terminal reaches (closed, deny by default).** An agent that may *write* a shared
   folder and may run a program there that executes project-defined code (a `git` filter or `.git/config` driver, an npm
   script, a Python script it can edit, ...) can run code as your user. Environment settings cannot disable such named
   drivers, and a list of "dangerous" programs can never be complete. **Enforced rule:** a host terminal command is refused
   unless it is on the short list of print-only programs (`ls`, `cat`, `echo`, `pwd`, `head`, `tail`, `wc`, `sleep`, ...) when
   **any agent of the owner** holds a *current* write or delete grant on a host folder that contains, or lies inside, the
   working directory **or any argument resolved against it** (`git -C dir`, `--prefix`, `--manifest-path`, ...). Links are
   resolved, the program is also identified by its real name (a renamed or symlinked `git` is still `git`), the check runs on
   every call before any approval, and the denial (`HOST_COMMAND_NOT_ALLOWED`) is audited. Revoking the write grants lifts
   it on the next call. Consequence for users: a folder that some agent can write is a folder where terminal commands other
   than the print-only ones do not run; use a read-only folder for those. Remaining gaps: a `.git` *file* that the user
   created pointing to a git directory elsewhere that an agent can write is not followed; and write access that does not go
   through NEXUS (another program on your machine) is out of scope.
2. Realtime topics other than `execution:<id>` are not owner-scoped: acceptable while there is exactly one local user.
3. Environment containers keep `CAP_SETUID/SETGID/DAC_OVERRIDE/...` inside their own network namespace (needed by the desktop
   stack); isolation relies on the container boundary, the per-environment network and `no-new-privileges`, not on a
   user-namespace remap. Rootless Docker would tighten this and is a later hardening step.
4. Transitive dependency licenses were not audited (T260 covers direct dependencies).

### Sign-off

- Technical review of the invariants above against the code and tests: **done 2026-11-18** (implementation agent, with the
  findings above fixed and covered by tests).
- Formal sign-off by the project owner: **declined by the owner (2026-11-18)**. No signature was recorded. The review stands as
  an engineering review only; revisit if NEXUS is ever shared beyond a single trusted local user or distributed.
