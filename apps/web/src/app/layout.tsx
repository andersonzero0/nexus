import { Button } from "@heroui/react";
import { Link, Outlet } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { usePendingCount, useApprovalsLive } from "../features/approvals/api";
import { setThemePreference, type ThemePreference } from "../shared/theme";
import { useThemePreference } from "../shared/theme/use-theme";
import { ApprovalIcon, AuditIcon, ExternalLinkIcon, ShieldIcon, ExecutionsIcon, HomeIcon, MachineIcon, MoonIcon, PlugIcon, ProvidersIcon, SettingsIcon, SignOutIcon, SunIcon, ThemeIcon, AgentIcon, type NexusIcon } from "../shared/ui/icons";
import { StatusMark } from "../shared/ui/status-mark";
import type { ConnectionState } from "../shared/ws/client";
import { useApi, useWs, AUTH_STATE_KEY } from "./providers";

// Link names are part of the E2E contract (us1–us5): do not rename.
const NAV: ReadonlyArray<{ to: string; label: string; Icon: NexusIcon }> = [
  { to: "/", label: "Home", Icon: HomeIcon },
  { to: "/agents", label: "Agents", Icon: AgentIcon },
  { to: "/executions", label: "Executions", Icon: ExecutionsIcon },
  { to: "/environments", label: "Environments", Icon: MachineIcon },
  { to: "/resources", label: "Resources", Icon: PlugIcon },
  { to: "/host", label: "Host access", Icon: ShieldIcon },
  { to: "/integrations", label: "Integrations", Icon: ExternalLinkIcon },
  { to: "/approvals", label: "Approvals", Icon: ApprovalIcon },
  { to: "/audit", label: "Audit", Icon: AuditIcon },
  { to: "/providers", label: "Providers", Icon: ProvidersIcon },
  { to: "/settings", label: "Settings", Icon: SettingsIcon },
];

const CONNECTION_VALUE: Record<ConnectionState, string> = { open: "online", connecting: "connecting", reconnecting: "reconnecting", closed: "offline" };

function ConnectionBadge() {
  const ws = useWs();
  const [state, setState] = useState<ConnectionState>(ws.state);
  useEffect(() => ws.onState(setState), [ws]);
  return (
    <div role="status" aria-label="Connection" className="px-1 py-2">
      <StatusMark domain="socket" value={CONNECTION_VALUE[state]} size="sm" />
    </div>
  );
}

const NEXT_THEME: Record<ThemePreference, ThemePreference> = { system: "light", light: "dark", dark: "system" };
const THEME_ICON: Record<ThemePreference, NexusIcon> = { system: ThemeIcon, light: SunIcon, dark: MoonIcon };

/** Cycles system → light → dark; the accessible name always states the current preference. */
function ThemeSwitch() {
  const pref = useThemePreference();
  const Icon = THEME_ICON[pref];
  return (
    <Button
      isIconOnly
      variant="ghost"
      aria-label={`Theme: ${pref}`}
      onPress={() => {
        setThemePreference(NEXT_THEME[pref]);
      }}
    >
      <Icon />
    </Button>
  );
}

function SignOut({ compact }: { compact?: boolean }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const signOut = () => {
    void api.post("/auth/logout").then(() => queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY }));
  };
  return compact ? (
    <Button isIconOnly variant="ghost" aria-label="Sign out" onPress={signOut}>
      <SignOutIcon />
    </Button>
  ) : (
    <Button variant="ghost" onPress={signOut}>
      <SignOutIcon />
      Sign out
    </Button>
  );
}

const LINK_BASE = "relative flex shrink-0 items-center gap-2 rounded-[var(--nx-radius-md)] px-3 py-2 text-[var(--nx-ink-2)] transition-colors hover:bg-[var(--nx-surface-3)] hover:text-[var(--nx-ink-1)]";
const LINK_ACTIVE = "relative flex shrink-0 items-center gap-2 rounded-[var(--nx-radius-md)] px-3 py-2 bg-[var(--nx-accent-soft)] font-medium text-[var(--nx-ink-1)]";

export function AppLayout() {
  // the one subscription to the `approvals` topic: every approval view and the nav badge share its query cache
  useApprovalsLive();
  const pending = usePendingCount();
  return (
    <div className="flex min-h-screen flex-col bg-[var(--nx-bg)] text-[var(--nx-ink-1)] md:flex-row">
      <a href="#main" className="nx-skip-link">
        Skip to content
      </a>
      {/* One landmark: a rail on wide screens, a compact scrolling top bar on small ones. */}
      <nav aria-label="Main" className="flex shrink-0 flex-col gap-2 border-b border-[var(--nx-line)] bg-[var(--nx-surface-1)] p-2 md:w-[var(--nx-nav-width)] md:border-b-0 md:border-r md:p-4">
        <div className="flex items-center justify-between md:mb-4">
          <span className="px-2 text-xl tracking-wide" style={{ fontFamily: "var(--nx-font-wordmark)" }} aria-label="NEXUS">
            NEXUS
          </span>
          <div className="flex items-center gap-1 md:hidden">
            <ConnectionBadge />
            <ThemeSwitch />
            <SignOut compact />
          </div>
        </div>
        <ul className="flex gap-1 overflow-x-auto md:flex-1 md:flex-col md:overflow-visible">
          {NAV.map(({ to, label, Icon }) => (
            <li key={to} className="shrink-0">
              <Link to={to} className={LINK_BASE} activeProps={{ "aria-current": "page", className: LINK_ACTIVE }} activeOptions={{ exact: true }}>
                <Icon />
                <span>{label}</span>
                {to === "/approvals" && pending > 0 ? (
                  <span
                    data-testid="pending-badge"
                    aria-label={`${String(pending)} waiting for you`}
                    className="ml-1 inline-block rounded-full border border-[var(--nx-status-attention)] bg-[var(--nx-status-attention-soft)] px-2 text-xs font-medium text-[var(--nx-status-attention-ink)]"
                  >
                    {pending}
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
        <div className="hidden flex-col gap-1 md:flex">
          <ConnectionBadge />
          <div className="flex items-center justify-between">
            <ThemeSwitch />
            <SignOut />
          </div>
        </div>
      </nav>
      <main id="main" className="min-w-0 flex-1">
        <Outlet />
      </main>
    </div>
  );
}
