# Spike S2 — Selkies behind the control-plane proxy (T021)

**Verdict: PASS (primary plan holds; no fallback needed).** Run 2026-11-16 against `baseimage-selkies:debiantrixie`
(Selkies 2.2.1) in the prototype image, hardened per `contracts/environment-runtime.md`.

| # | Check | Result |
|---|---|---|
| 1 | HTTP proxy through a cookie-authenticated front (`proxy.mjs`): no session → 401, session → 200, `/api/status` 200; the browser never sees the container password | PASS |
| 2 | WebSocket upgrade proxied (`/api/websockets`, subprotocol `selkies`), bidirectional, text + binary frames | PASS |
| 3 | Secure mode: container started with `SELKIES_MASTER_TOKEN`; `POST /api/tokens` (replaces the token table) accepted with the master token carried in `Selkies-Authorization: Bearer …` (the `Authorization` header is taken by nginx basic auth); wrong master → 401 | PASS |
| 4 | Roles: viewer token → `AUTH_SUCCESS {"role":"viewer"}` + `MK_ACCESS,0` (no keyboard/mouse); controller token → `role controller` + `MK_ACCESS,1`; bogus token → close 4001; no credentials → 401 | PASS |
| 5 | Proxy selects the token by mode (`/stream/view/**` vs `/stream/control/**`); a `?token=` supplied by the browser is stripped and ignored (viewer stays viewer) | PASS |
| 6 | On-demand encoding: container CPU 0.6 % idle → 7–14 % while a client streams → back to ≈1–3 % after disconnect; frames flow only after `START_VIDEO` | PASS |
| 7 | Quality mapping: client `SETTINGS,{framerate,video_crf,…}` is accepted for controller sessions (rate/CRF are client-sent settings, not server-wide) | PASS (see note) |

## Findings that shape the implementation
- **Reconnect rate limit**: Selkies closes with `4029` when the same client IP reconnects within a short window. Behind
  the container's nginx every client appears as `127.0.0.1`, so the proxy MUST serialize/space connections per
  environment (≥ ~2 s between handshakes) and the monitor must back off on `4029`.
- **Token lifecycle**: the table is a full replacement. The control plane keeps one master token per environment (stored
  encrypted) and re-provisions `{ viewer-<random>: viewer, control-<random>: controller }` on environment start and whenever
  it issues or revokes a control token (revocation = re-POST without the token; live clients are reconciled by Selkies).
- **Quality**: `low|balanced|high` is applied by whoever speaks the Selkies client protocol. If the monitor embeds the stock
  Selkies web client, quality is a container start default (`SELKIES_FRAMERATE`, `SELKIES_H264_CRF`, …) and a change needs
  a stream reconnect; if NEXUS ships its own thin client it sends `SETTINGS` directly. Frame-rate differences are not
  visible on a static desktop (frames are sent on change), so the mapping was verified by acceptance, not by fps.
- `/api/sessions` and the control endpoints need the master token as `Authorization: Bearer`, which collides with nginx
  basic auth; only `/api/tokens` and `/api/switch` accept the `Selkies-Authorization` fallback. NEXUS only needs `/api/tokens`.

## Fallback (not needed)
Two basic-auth credentials (`PASSWORD` control, `SELKIES_BASIC_AUTH_VIEWONLY_PASSWORD` view-only) selected by the proxy.

Files: `proxy.mjs` (stand-in proxy), `via-proxy.mjs`, `ws-roles.mjs`, `stream-demand.mjs`.
