import { Button } from "@heroui/react";
import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePendingCount, useApprovalsLive } from "../features/approvals/api";
import { setThemePreference, type ThemePreference } from "../shared/theme";
import { useThemePreference } from "../shared/theme/use-theme";
import { AgentIcon, ApprovalIcon, ExecutionsIcon, HomeIcon, MachineIcon, MenuIcon, MoonIcon, NewChatIcon, SearchIcon, SettingsIcon, SignOutIcon, SunIcon, ThemeIcon, type NexusIcon } from "../shared/ui/icons";
import { HeaderBar } from "../shared/ui/header-bar";
import { StatusMark } from "../shared/ui/status-mark";
import type { ConnectionState } from "../shared/ws/client";
import { GlobalSearch } from "./global-search";
import { NavDrawer } from "./nav-drawer";
import { useApi, useWs, AUTH_STATE_KEY } from "./providers";
import { requestNewChat } from "./new-chat";
import { RecentChats } from "./recent-chats";
import { PLACES, placeOf, type PlaceId } from "./sections";

// Place names are part of the E2E contract: do not rename.
const PLACE_ICON: Record<PlaceId, NexusIcon> = { home: HomeIcon, inbox: ApprovalIcon, agents: AgentIcon, machines: MachineIcon, activity: ExecutionsIcon, settings: SettingsIcon };
const TOP: ReadonlyArray<PlaceId> = ["home", "inbox"];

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

const LINK = "relative flex shrink-0 items-center gap-2 px-3 py-2 transition-colors";
const LINK_IDLE = `${LINK} text-[var(--nx-ink-2)] hover:bg-[var(--nx-row-hover)] hover:text-[var(--nx-ink-1)]`;
const LINK_CURRENT = `${LINK} bg-[var(--nx-row-selected)] font-medium text-[var(--nx-ink-1)]`;

const WIDE_QUERY = "(min-width: 768px)";
function subscribeWide(cb: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener("change", cb);
  return () => { mq.removeEventListener("change", cb); };
}
/** True from 768 px up (sidebar visible); without matchMedia the wide layout is assumed. */
function useIsWide(): boolean {
  return useSyncExternalStore(subscribeWide, () => (typeof window.matchMedia === "function" ? window.matchMedia(WIDE_QUERY).matches : true), () => true);
}

function PlaceLink({ id, onNavigate, pending }: { id: PlaceId; onNavigate?: (() => void) | undefined; pending: number }) {
  const place = PLACES.find((p) => p.id === id);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  if (!place) return null;
  const Icon = PLACE_ICON[id];
  // a chat open from Recent is the current page, not Home as well
  const current = placeOf(pathname) === id && !(id === "home" && pathname.startsWith("/c/"));
  return (
    <li>
      <Link to={place.to} aria-current={current ? "page" : undefined} className={current ? LINK_CURRENT : LINK_IDLE} style={{ borderRadius: "var(--nx-radius-md)" }} onClick={onNavigate}>
        <Icon />
        <span>{place.label}</span>
        {id === "inbox" && pending > 0 ? (
          <span
            data-testid="pending-badge"
            aria-label={`${String(pending)} waiting for you`}
            className="ml-auto inline-block rounded-full border border-[var(--nx-status-attention)] bg-[var(--nx-status-attention-soft)] px-2 text-xs font-medium text-[var(--nx-status-attention-ink)]"
          >
            {pending}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

function SidebarBody({ pending, onSearch, onNavigate, end }: { pending: number; onSearch: () => void; onNavigate?: (() => void) | undefined; end?: React.ReactNode }) {
  return (
    <>
      <HeaderBar
        start={
          <Button isIconOnly variant="ghost" className="min-h-11 min-w-11" aria-label="Search" onPress={onSearch}>
            <SearchIcon />
          </Button>
        }
        title={<span className="text-xl tracking-wide" style={{ fontFamily: "var(--nx-font-wordmark)" }}>nexus</span>}
        end={
          <>
            <Link to="/" aria-label="New chat" title="New chat" onClick={() => { requestNewChat(); onNavigate?.(); }} className="inline-flex min-h-11 min-w-11 items-center justify-center text-[var(--nx-ink-2)] transition-colors hover:bg-[var(--nx-row-hover)] hover:text-[var(--nx-ink-1)]" style={{ borderRadius: "var(--nx-radius-md)" }}>
              <NewChatIcon />
            </Link>
            {end}
          </>
        }
      />
      <nav aria-label="Main" className="flex flex-1 flex-col gap-3 overflow-y-auto px-2 py-2">
        <ul className="flex flex-col gap-0.5">
          {TOP.map((id) => <PlaceLink key={id} id={id} pending={pending} onNavigate={onNavigate} />)}
        </ul>
        <RecentChats {...(onNavigate ? { onNavigate } : {})} />
        <ul className="flex flex-col gap-0.5">
          {PLACES.filter((p) => !TOP.includes(p.id)).map((p) => <PlaceLink key={p.id} id={p.id} pending={pending} onNavigate={onNavigate} />)}
        </ul>
      </nav>
      <div className="flex flex-col gap-1 border-t border-[var(--nx-line)] px-2 py-2">
        <ConnectionBadge />
        <div className="flex items-center justify-between">
          <ThemeSwitch />
          <SignOut />
        </div>
      </div>
    </>
  );
}

export function AppLayout() {
  // the one subscription to the `approvals` topic: every approval view and the Inbox badge share its query cache
  useApprovalsLive();
  const pending = usePendingCount();
  const wide = useIsWide();
  const [searchOpen, setSearchOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  // the canvas is the home until phase 7 and owns Ctrl/Cmd+K there with its own palette; its listener is re-added every render, so it cannot be relied on to run first
  const canvasOwnsSearch = useRouterState({ select: (s) => s.location.pathname === "/map" });
  useEffect(() => {
    if (canvasOwnsSearch) return;
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [canvasOwnsSearch]);
  useEffect(() => { if (wide) setDrawerOpen(false); }, [wide]);

  return (
    <div className={`flex min-h-screen bg-[var(--nx-bg)] text-[var(--nx-ink-1)] ${wide ? "flex-row" : "flex-col"}`}>
      <a href="#main" className="nx-skip-link">
        Skip to content
      </a>
      {wide ? (
        <aside className="flex w-[var(--nx-nav-width)] shrink-0 flex-col border-r border-[var(--nx-line)] bg-[var(--nx-sidebar-bg)]">
          <SidebarBody pending={pending} onSearch={() => { setSearchOpen(true); }} />
        </aside>
      ) : (
        <>
          <HeaderBar
            className="border-b border-[var(--nx-line)] bg-[var(--nx-sidebar-bg)]"
            start={
              <Button ref={menuButton} isIconOnly variant="ghost" className="relative min-h-11 min-w-11" aria-label={pending > 0 ? `Open navigation, ${String(pending)} waiting for you` : "Open navigation"} onPress={() => { setDrawerOpen(true); }}>
                <MenuIcon />
                {pending > 0 ? (
                  // the Inbox lives in the closed drawer on a phone: the count must not hide with it
                  <span
                    aria-hidden="true"
                    data-testid="menu-pending-badge"
                    className="absolute -right-1 -top-1 min-w-5 rounded-full border border-[var(--nx-status-attention)] bg-[var(--nx-status-attention-soft)] px-1 text-center text-xs font-medium text-[var(--nx-status-attention-ink)]"
                  >
                    {pending}
                  </span>
                ) : null}
              </Button>
            }
            title={<span className="text-xl tracking-wide" style={{ fontFamily: "var(--nx-font-wordmark)" }}>nexus</span>}
            end={
              <Button isIconOnly variant="ghost" className="min-h-11 min-w-11" aria-label="Search" onPress={() => { setSearchOpen(true); }}>
                <SearchIcon />
              </Button>
            }
          />
          <NavDrawer open={drawerOpen} onClose={() => { setDrawerOpen(false); }} returnFocus={menuButton}>
            <SidebarBody pending={pending} onSearch={() => { setDrawerOpen(false); setSearchOpen(true); }} onNavigate={() => { setDrawerOpen(false); }} />
          </NavDrawer>
        </>
      )}
      <main id="main" className="min-w-0 flex-1">
        <Outlet />
      </main>
      <GlobalSearch open={searchOpen} onClose={() => { setSearchOpen(false); }} />
    </div>
  );
}
