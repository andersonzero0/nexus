import { Link, useRouterState } from "@tanstack/react-router";

export interface SectionTab {
  readonly to: string;
  readonly label: string;
}

const isCurrent = (pathname: string, to: string) => pathname === to || pathname.startsWith(`${to}/`);

/** Tabs that group the pages of one place (a `nav` of its own, never the Main landmark). */
export function SectionTabs({ label, tabs }: { label: string; tabs: ReadonlyArray<SectionTab> }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return (
    <nav aria-label={label} className="flex gap-1 overflow-x-auto border-b border-[var(--nx-line)] px-3 py-1.5">
      {tabs.map((tab) => {
        const current = isCurrent(pathname, tab.to);
        return (
          <Link
            key={tab.to}
            to={tab.to}
            aria-current={current ? "page" : undefined}
            className={`shrink-0 px-3 py-1 text-sm transition-colors ${current ? "bg-[var(--nx-row-selected)] font-medium text-[var(--nx-ink-1)]" : "text-[var(--nx-ink-2)] hover:bg-[var(--nx-row-hover)] hover:text-[var(--nx-ink-1)]"}`}
            style={{ borderRadius: "var(--nx-radius-pill)" }}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
