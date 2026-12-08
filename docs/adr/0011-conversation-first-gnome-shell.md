# ADR-0011: Conversation-first home and a GNOME-style shell

- **Status**: Accepted (2026-12-08)
- **Source**: `docs/superpowers/specs/2026-12-08-ui-simplification-design.md`, `DESIGN.md`, plan `docs/superpowers/plans/2026-12-08-ui-phase-1-foundation.md`; supersedes the canvas parts of ADR-0008

## Decision
Frontend first (`apps/web`); two small read-only endpoints arrive later (see below).

- **Home is the conversation, not the canvas.** The canvas workspace (spec 002, ADR-0008) is removed in stages: it keeps `/` during phase 1, moves to `/map` in phase 2 and is deleted in phase 7 together with `@xyflow/react`, `@dagrejs/dagre`, its arrangement storage and its unit and e2e tests.
- **Six places instead of eleven pages**: Home, Inbox, Agents, Machines (environments, resources, host access, integrations), Activity (executions, audit) and Settings (settings, providers). Every old route keeps working as a tab of its place; links and e2e names are unchanged. Access is granted on the agent page ("Can use"), replacing the line drawn on the canvas (same grant rules and approval defaults).
- **Look**: GNOME/libadwaita language built in-house on HeroUI v3 and our tokens, no GTK code: header bars, a split sidebar with its own header, boxed lists, pill and flat buttons, bottom toasts. UI font is Inter (the base of Adwaita Sans) instead of Geist; Bricolage Grotesque stays for the greeting and titles; Geist Mono for technical facts; the Geist Pixel wordmark is dropped. Pixel mascots, stickers and the on/off personality switch stay.
- **Navigation shell (phase 1)**: `app/layout.tsx` with `HeaderBar`, `NavDrawer` (below 768 px), `GlobalSearch` (Ctrl/Cmd+K) and `app/sections.ts` mapping routes to places; `SectionTabs` group the old pages.
- **Backend (phases 2 and 6)**: only two read-only, owner-scoped endpoints: recent conversations across agents, and a unified activity feed (executions, approvals, audit) with server-side order, cursor paging and filters. No permission or execution change.
- **Desktop shell (later, separate design)**: Tauri v2 around the same UI (WebKitGTK on Linux), Node services as a sidecar, system accent from the freedesktop portal; Electron is the fallback.

## Alternatives rejected
- Keep the canvas as home and only simplify it: it stays the most complex screen and competes with the conversation, which is the main use.
- Rewrite the whole UI on one branch, or build a parallel `/v2`: large single review and duplicated live state for a one-person app; phased migration keeps every flow working at each step.
- Switch component library: HeroUI plus tokens already carries the look, and swapping costs the whole app without improving usability.
