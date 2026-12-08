import { Link } from "@tanstack/react-router";
import { useId, type ReactNode } from "react";

/** A rounded box of rows separated by hairlines (the libadwaita "boxed list"), with an optional visible group label. */
export function BoxedList({ label, children }: { label?: string; children: ReactNode }) {
  const labelId = useId();
  return (
    <section className="flex flex-col gap-1.5">
      {label ? (
        <h2 id={labelId} className="px-1 text-sm font-medium text-[var(--nx-ink-1)]">
          {label}
        </h2>
      ) : null}
      <div role="list" aria-labelledby={label ? labelId : undefined} className="overflow-hidden border border-[var(--nx-line)] bg-[var(--nx-surface-1)]" style={{ borderRadius: "var(--nx-radius-window)" }}>
        {children}
      </div>
    </section>
  );
}

export interface BoxedRowProps {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly end?: ReactNode;
  readonly to?: string;
  readonly onPress?: () => void;
}

const ROW = "flex w-full items-center gap-3 border-b border-[var(--nx-line)] px-3 py-2.5 text-left last:border-b-0";
const ROW_ACTION = `${ROW} transition-colors hover:bg-[var(--nx-row-hover)]`;

export function BoxedRow({ icon, title, subtitle, end, to, onPress }: BoxedRowProps) {
  const body = (
    <>
      {icon ? <span className="shrink-0 text-[var(--nx-ink-2)]">{icon}</span> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{title}</span>
        {subtitle ? <span className="truncate text-sm text-[var(--nx-ink-2)]">{subtitle}</span> : null}
      </span>
      {end ? <span className="shrink-0">{end}</span> : null}
    </>
  );
  return (
    <div role="listitem">
      {to ? (
        <Link to={to} className={ROW_ACTION}>
          {body}
        </Link>
      ) : onPress ? (
        <button type="button" className={ROW_ACTION} onClick={onPress}>
          {body}
        </button>
      ) : (
        <div className={ROW}>{body}</div>
      )}
    </div>
  );
}
