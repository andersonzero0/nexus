# ADR-0006: Desktop image, Selkies WebSocket streaming behind the control-plane proxy, Chromium sandbox decision, licensing

- **Status**: Accepted (2026-11-16)
- **Source**: research R7, R9; Spikes S2 (`apps/control-plane/spikes/s2-selkies-proxy/RESULT.md`), S3
  (`images/desktop-linux/spikes/s3-cdp/RESULT.md`), S4 (`apps/environment-runtime/spikes/s4-isolation/RESULT.md`);
  constitution Principles II, III, VIII

## Context
Environments are Linux desktop containers the user can watch and take over live (FR-044..FR-051) while agents act in them.
The browser must never reach a container directly, secrets must not reach the browser, and containers must not reach NEXUS.

## Decision
1. **Image**: `images/desktop-linux` builds `FROM ghcr.io/linuxserver/baseimage-selkies:debiantrixie@sha256:8ec2ec5f…` (tag **and**
   digest; Debian 13; ≈3.7 GB base, ≈4.4 GB with XFCE + Chromium + xdotool + ImageMagick) and adds the env-agent (R8).
2. **Streaming**: Selkies **WebSocket mode** (nginx :3000 → `/api/websockets`), WebRTC unused. The control plane reverse-proxies
   `/api/environments/:id/stream/{view|control}/**` (HTTP + WS upgrade), authenticating the user by session cookie and
   injecting the container's basic-auth password; the browser never holds it (S2 #1,#2).
3. **Roles**: Selkies **secure mode** (`SELKIES_MASTER_TOKEN`, per-environment, encrypted at rest). The control plane
   provisions `POST /api/tokens` with a viewer token and, only while the user has taken control, a controller token; the
   proxy chooses the token by path and ignores browser-supplied ones (S2 #3–#5). Master token travels in
   `Selkies-Authorization` because `Authorization` carries basic auth.
4. **Rate limit**: the proxy spaces Selkies handshakes per environment (≥ 2 s) and the monitor backs off on close `4029` (S2).
5. **On-demand streaming**: no client → no encoding (CPU ≈ 0.6 % idle, S2 #6). Agent-side visuals use action-linked screenshots.
6. **Quality** `low|balanced|high`: container start defaults (`SELKIES_FRAMERATE`/CRF) if the stock Selkies client is
   embedded; client `SETTINGS` if NEXUS ships its own thin client (S2 #7).
7. **Chromium sandbox**: **`--no-sandbox` inside the hardened container** (S3: sandboxed Chromium cannot start under
   `CapDrop ALL` + `no-new-privileges`; `CAP_SYS_ADMIN` rejected). CDP bound to container loopback, exposed only via the
   authenticated env-agent proxy. Residual risk documented; containment = container boundary + S4.
7a. **Browser URL restrictions are enforced by a filtering proxy, not by Playwright.** Playwright's `route()` is never
   called for redirect hops (it auto-continues them), so a `urlAllow`/`urlDeny` check there is bypassable (proved by
   `adapters-visual.test.ts`: the redirect target received the request). Chromium therefore runs with
   `--proxy-server=http://127.0.0.1:8899 --proxy-bypass-list=<-loopback>`; the env-agent's `FilterProxy` applies
   `checkUrlRestrictions` to every request and CONNECT (hosts only for HTTPS) using the policy the control plane pushes
   with `PUT /browser/policy` before each browser operation, resets it when the session closes, and never proxies the
   agent's own loopback ports (CDP 9222, agent 7801, proxy 8899). The Playwright route stays as a second layer.
7b. **The stream page shares the control plane's origin** (the proxy serves the stock Selkies client under
   `/api/environments/:id/stream/**`). Mitigations: the path is validated and rebuilt against the fixed container host
   (no backslash/encoded-slash/dot-segment tricks); Selkies' token/file/session/recording endpoints are unreachable;
   only GET/HEAD; upstream cookies never reach the browser; a CSP (no external hosts, no framing), `X-Frame-Options` and
   `Cross-Origin-Resource-Policy` are always sent. **Residual risk**: script served by the Selkies client runs with the
   user's origin; it is vendor code, not guest content. A separate cookie-less origin for the stream is the follow-up if
   Selkies is ever extended with guest-controlled content.
7c. **Environment filesystem and terminal (US5).** `fs.*` and `terminal.exec` run through the env-agent, confined to
   `/config/workspace`: paths are relative with no `..`/NUL, no component may be a symlink (checked with `lstat`), and the
   opened descriptor's real location (`/proc/self/fd/<fd>`) must still be inside the root (closes the check/open race).
   Writes create parents one level at a time, each verified, so a link is never followed out. The terminal runs ONE program
   with an argv array (no shell), a confined `cwd`, a scrubbed environment (no env-agent token or Selkies secrets), a hard
   timeout that kills the process group, and capped output. **Residual risk**: `terminal.exec` runs as the desktop user
   inside the container, so a command can read that user's other processes (for example `/proc/<env-agent pid>/environ`,
   which holds the env-agent token) and drive the X display. The container is the boundary, not the terminal: the token is
   only valid on the environment's own network. Treat a `terminal.exec` grant as full control of that one environment.
   **The same holds for `desktop.input`** (tested 2026-12-03): Alt+F2 opens the Application Finder (`xfce4-appfinder`, "Run Program..."), and a
   command typed there runs as the desktop user, so a grant with only mouse and keyboard is also a shell in that environment, without going
   through `terminal.exec`. The base image strips the terminal emulators (`DISABLE_TERMINALS`) but not this dialog, and a graphical desktop has
   other ways to start a program ("Open With" with a custom command, file-manager custom actions, launchers), so removing one entry would hide the
   problem, not end it. Decision: both capabilities are medium sensitivity and carry the same trust; the grant screen says so, and the container
   stays the boundary. Raising `desktop.input` to approval-by-default is a separate owner decision.
8. **Isolation**: own `nexus-env-<id>` bridge, no published ports/socket/host mounts (S4 PASS). The one gap — host services
   on `0.0.0.0` reachable via the gateway — is closed by an opt-in `DOCKER-USER` rule installed by setup; `nexus doctor`
   warns without it.
9. **Licensing**: Selkies is MPL-2.0; linuxserver base scripts GPL-3.0. NEXUS uses the base unmodified and publishes its
   Dockerfile; distributing a **built** image carries GPL source-offer duties for those parts. Default distribution is
   "build locally from the Dockerfile" (`pnpm images:build desktop-linux`), not shipping the image.

## Consequences
- Disk: ≈ 4.4 GB per host for the image plus a `/config` volume per environment; `nexus doctor` checks free space.
- Memory: a running desktop idles ≈ 390 MiB, template minimum stays 2 GB.
- If Selkies changes secure-mode semantics, fallback is two basic-auth credentials chosen by the proxy (R7).
- `--no-sandbox` is revisited when a base image/kernel combination supports Chromium's sandbox under `CapDrop ALL`.
