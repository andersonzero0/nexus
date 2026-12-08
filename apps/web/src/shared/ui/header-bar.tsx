import type { ReactNode } from "react";

export interface HeaderBarProps {
  readonly start?: ReactNode;
  readonly title?: ReactNode;
  readonly end?: ReactNode;
  readonly className?: string;
}

/** GNOME-style header bar: start slot, centred title, end slot, one fixed height. */
export function HeaderBar({ start, title, end, className = "" }: HeaderBarProps) {
  return (
    <header className={`flex shrink-0 items-center gap-2 px-2 ${className}`} style={{ height: "var(--nx-headerbar-height)" }}>
      <div className="flex min-w-0 shrink-0 items-center gap-1">{start}</div>
      <div className="min-w-0 flex-1 truncate text-center font-medium">{title}</div>
      <div className="flex min-w-0 shrink-0 items-center gap-1">{end}</div>
    </header>
  );
}
