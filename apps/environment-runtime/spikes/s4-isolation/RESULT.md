# Spike S4 — network and host isolation of an environment container (T023)

**Verdict: PASS for NEXUS services, other environments and the Docker socket. One residual risk (host services bound to
all interfaces) → install-time `DOCKER-USER` rule is the documented mitigation.** Run 2026-11-16 with `probe.sh`.

| Probe (from inside the container, user `abc`) | Result |
|---|---|
| Host service bound to `127.0.0.1` via the bridge gateway | blocked ✔ (all NEXUS services — control plane, Postgres 55432, Redis 56379, Unix sockets — bind loopback/Unix only) |
| Another environment container on its own `nexus-env-<id>` bridge | blocked ✔ |
| `nexus-core` compose network container (Postgres) by IP | blocked ✔ |
| Docker socket present | absent ✔ (`svc-docker` in the base image is dormant without a socket) |
| Mounts | named volume only (`/config`), no host bind mounts ✔ |
| Published ports | none ✔ |
| Effective caps | `0x800000fb` (CHOWN, DAC_OVERRIDE, FOWNER, FSETID, KILL, SETGID, SETUID, SETFCAP) |

## Residual risk
A host service bound to `0.0.0.0` (e.g. a dev server the user runs) **is reachable** from an environment via the bridge
gateway IP (probe: `python3 -m http.server --bind 0.0.0.0` → open). Outbound internet is also open by design
(the browser needs it).

## Mitigation (fallback from plan, adopted)
`nexus setup`/the environment runtime installs, when it can, a rule dropping traffic from `nexus-env-*` bridges to the host:
`iptables -I DOCKER-USER -i br-<id> -m addrtype --dst-type LOCAL -j DROP` (and `-d <RFC1918/link-local>` for LAN
protection, user-configurable). Requires root, so it is an explicit, opt-in setup step; `nexus doctor` reports
"host services reachable from environments" when absent. **Not applied by this spike** (no host firewall changes were made).
The user-facing environment screen shows the warning until the rule is present.

Files: `probe.sh`.
