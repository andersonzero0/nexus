# Spike S3 — Chromium on the Selkies display + Playwright over CDP (T022)

**Verdict: PARTIAL — CDP path PASS; sandboxed Chromium FAIL → documented fallback `--no-sandbox` applies.**
Run 2026-11-16, kernel 7.0, Docker 29.8, container hardened per the contract (`CapDrop ALL` + 8 minimal caps,
`no-new-privileges`, default seccomp, own bridge).

## Sandbox attempts (Chromium 156, Debian trixie)
| Config | Result |
|---|---|
| Default seccomp, sandbox ON | `No usable sandbox!` (userns `clone` blocked without `CAP_SYS_ADMIN`; setuid helper impossible under `no-new-privileges`) |
| Docker default profile + allow `clone/clone3/unshare/setns` (`nexus-chromium-seccomp.json`) | `unshare -Ur` works for the user, but Chromium's zygote exits (`Zygote process exited prematurely`) |
| Same + `systempaths=unconfined` | same failure |
| Adding `CAP_SYS_ADMIN` | **not tried** — it defeats the cap-drop hardening, worse than `--no-sandbox` |

## Decision
Run Chromium with `--no-sandbox` (set via `CHROMIUM_FLAGS`, kept out of the default image so it is explicit in the template
manifest). **Documented residual risk**: a renderer exploit is not contained by Chromium's own sandbox; containment relies
on the container boundary (non-root user `abc`, all caps dropped except the init set, `no-new-privileges`, seccomp, own
bridge with no route to NEXUS/other environments — see S4, read-only access to nothing on the host). Mitigations kept:
CDP bound to `127.0.0.1:9222` inside the container and only reachable through the authenticated env-agent proxy; agents
only reach `http(s)` via `browser.navigate`; per-environment disposable profile on the `/config` volume.
Revisit when the base image ships a kernel/userns combination that works under `CapDrop ALL`.

## CDP proof (PASS)
`connect-over-cdp.mjs`: Playwright `chromium.connectOverCDP` through a TCP/WS forwarder on `:7801` (stand-in for the env-agent
`/browser/cdp` proxy) → `setContent`, `locator.innerText`, `screenshot` (8.7 kB) all OK; the same Chromium window is the one
visible on the Selkies display (`xdotool` window name `about:blank - Chromium`; X11 screenshot of the root window 31 kB).
CDP `/json/version` must be requested with an IP/localhost `Host`, which the proxy preserves.

Files: `run-container.sh`, `nexus-chromium-seccomp.json` (kept as evidence; not used), `cdp-forward.py`, `connect-over-cdp.mjs`.
