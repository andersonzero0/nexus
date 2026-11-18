# Frontend integrations record (T017, research R18)

Verified 2026-11-16 per the constitution's AI-tooling procedure. Re-verify before large UI work.

| Resource | Verified | License | Purpose / decision |
|---|---|---|---|
| HeroUI MCP server — npm `@heroui/react-mcp` 1.1.4 (repo `heroui-inc/heroui-mcp`) | Yes: package exists on npm; install documented at `https://heroui.com/en/docs/react/getting-started/mcp-server` (`npx -y @heroui/react-mcp@latest`; `.mcp.json` entry `{ "command": "npx", "args": ["-y", "@heroui/react-mcp@latest"] }`) | MIT | Component documentation lookup while building `apps/web`. Package name confirmed (research R18 had it as "to be confirmed"). Not added to the repo's `.mcp.json`; each implementer enables it locally. |
| HeroUI `llms.txt` — `https://heroui.com/llms.txt` (HTTP 200, ~83 KB, "HeroUI v3 Documentation") | Yes | MIT (library) | Index of v3 docs for AI tooling; fetch before building each view. |
| HeroUI `llms-full.txt` — `https://heroui.com/llms-full.txt` (HTTP 200, ~7.5 MB) | Yes | MIT (library) | Full docs dump; too large to load whole, grep it by component. |
| HeroUI v3 (`@heroui/react`, `@heroui/styles` 3.2.x) | Yes: installed in `apps/web`, Tailwind CSS v4 + React Aria Components | MIT | Primary component system. `apps/web/src/index.css` imports `tailwindcss` then `@heroui/styles`. |
| Amicro | Not consulted | — | Reserved for specific empty-state/onboarding needs; record license and purpose on adoption. |
| Piixpal | Not consulted | — | Reserved for specific empty-state/onboarding needs; record license and purpose on adoption. |
| Stick It Up | Not consulted | — | Reserved for specific micro-interaction needs; record license and purpose on adoption. |

No design resource other than HeroUI is adopted. Any adoption MUST add a row here with license and purpose.

## Spec 002 — visual redesign and canvas (adopted 2026-11-17)

Verified with `pnpm view <pkg> license version time repository` on 2026-11-17 (publish dates checked; React Flow pinned below 13.x because 13.0 was one day old).

| Package (exact pin) | License | Purpose | Official source | AI integration found (research R14) |
|---|---|---|---|---|
| `@xyflow/react` 12.12.1 (NOT 13.x; revisit after the feature ships) | MIT | Canvas engine: pan/zoom, nodes, edges, keyboard/ARIA, minimap | https://reactflow.dev · github.com/xyflow/xyflow | Docs + published `.d.ts` only; no official MCP verified |
| `@dagrejs/dagre` 3.1.3 | MIT | First layout and "Tidy up" of the canvas | github.com/dagrejs/dagre | No integration available |
| `lucide-react` 1.74.0 | ISC | The single icon set, imported only through `src/shared/ui/icons.ts` | https://lucide.dev · github.com/lucide-icons/lucide | Docs only |
| `@fontsource-variable/bricolage-grotesque` 5.3.0 | OFL-1.1 | Display typeface (titles, block names) | https://fontsource.org | Docs only; no integration available |
| `@fontsource-variable/geist` 5.3.0 | OFL-1.1 | UI typeface | https://fontsource.org · https://vercel.com/font | Docs only; no integration available |
| `@fontsource-variable/geist-mono` 5.3.0 | OFL-1.1 | Monospace (ids, logs, masked params) | https://fontsource.org · https://vercel.com/font | Docs only; no integration available |
| `@fontsource/geist-pixel` 5.3.0 | OFL-1.1 | NEXUS wordmark only (never body text) | https://fontsource.org · https://vercel.com/font | Docs only; no integration available |

Fonts are self-hosted (latin subsets, ≈ 111 KB woff2 in total); nothing is fetched at runtime from a third party. `piixpal` and `stick-it-up` are added with the personality story (US7) and get their rows then.

