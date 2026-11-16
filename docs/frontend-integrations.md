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
