# @nexus/web

React 19 + Vite + HeroUI v3 + Tailwind CSS v4 SPA. It talks to the control plane only through REST and one
WebSocket under `/api` (constitution Principle IX); it never makes authorization decisions.

## Run (empty authenticated UI)

```bash
pnpm install
cp .env.example .env            # adjust ports/passwords if 5432/6379 are taken
pnpm infra:up                   # Postgres 18 + Redis 8 on 127.0.0.1
pnpm db:migrate
pnpm dev                        # control-plane :7701, agent-runtime, environment-runtime, web :7700
```

Open <http://127.0.0.1:7700>. First run asks for a local passphrase (>= 12 characters); afterwards you see the
authenticated shell (Home, Settings, theme switch, sign out). Use `localhost:7700` or `127.0.0.1:7700` — other
hosts are rejected by the control plane's Host/Origin guard.

## Layout

- `src/app/` router, providers (Query, API, WS), layout, auth gate
- `src/shared/` api client, ws client, theme tokens, loading/empty/error/success components
- `src/features/<area>/` one folder per product area

Every feature view renders through `shared/ui/states` (`QueryState`, `LoadingState`, `EmptyState`,
`ErrorState`, `SuccessState`) so no view can be blank or silent about failure (FR-062).
