import { Button } from "@heroui/react";
import { Link, Outlet } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { usePendingCount, useApprovalsLive } from "../features/approvals/api";
import { useApi, useWs, AUTH_STATE_KEY } from "./providers";
import type { ConnectionState } from "../shared/ws/client";

const NAV = [
  { to: "/", label: "Home" },
  { to: "/agents", label: "Agents" },
  { to: "/executions", label: "Executions" },
  { to: "/environments", label: "Environments" },
  { to: "/resources", label: "Resources" },
  { to: "/approvals", label: "Approvals" },
  { to: "/providers", label: "Providers" },
  { to: "/settings", label: "Settings" },
] as const;

function ConnectionBadge() {
  const ws = useWs();
  const [state, setState] = useState<ConnectionState>(ws.state);
  useEffect(() => ws.onState(setState), [ws]);
  if (state === "open") return null;
  return (
    <p role="status" className="px-3 py-2 text-sm text-muted">
      {state === "reconnecting" ? "Reconnecting…" : state === "connecting" ? "Connecting…" : "Offline"}
    </p>
  );
}

export function AppLayout() {
  const api = useApi();
  const queryClient = useQueryClient();
  // the one subscription to the `approvals` topic: every approval view and the nav badge share its query cache
  useApprovalsLive();
  const pending = usePendingCount();
  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <a href="#main" className="nx-skip-link">
        Skip to content
      </a>
      <nav aria-label="Main" className="hidden w-[var(--nx-nav-width)] shrink-0 flex-col border-r border-separator p-4 md:flex">
        <div className="mb-6 text-xl font-semibold tracking-tight">NEXUS</div>
        <ul className="flex flex-1 flex-col gap-1">
          {NAV.map((item) => (
            <li key={item.to}>
              <Link
                to={item.to}
                className="block rounded-[var(--nx-radius-md)] px-3 py-2 hover:bg-default"
                activeProps={{ "aria-current": "page", className: "block rounded-[var(--nx-radius-md)] px-3 py-2 bg-default font-medium" }}
                activeOptions={{ exact: true }}
              >
                {item.label}
                {item.to === "/approvals" && pending > 0 ? (
                  <span data-testid="pending-badge" aria-label={`${String(pending)} waiting for you`} className="ml-2 inline-block rounded-full border border-warning px-2 py-0.5 text-xs font-medium">{pending}</span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
        <ConnectionBadge />
        <Button
          variant="ghost"
          onPress={() => {
            void api.post("/auth/logout").then(() => queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY }));
          }}
        >
          Sign out
        </Button>
      </nav>
      <main id="main" className="min-w-0 flex-1">
        <Outlet />
      </main>
    </div>
  );
}
