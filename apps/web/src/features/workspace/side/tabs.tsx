import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabDef {
  readonly id: string;
  readonly label: string;
  readonly content: ReactNode;
}

/** Plain WAI-ARIA tabs (arrow keys, Home/End); the active panel is the only one rendered. */
export function Tabs({ label, tabs, active, onChange }: { label: string; tabs: readonly TabDef[]; active: string; onChange: (id: string) => void }) {
  const base = useId();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const current = tabs.find((t) => t.id === active) ?? tabs[0];
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const i = tabs.findIndex((t) => t.id === current?.id);
    const next = e.key === "ArrowRight" ? (i + 1) % tabs.length : e.key === "ArrowLeft" ? (i - 1 + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
    const target = tabs[next];
    if (!target) return;
    e.preventDefault();
    onChange(target.id);
    refs.current[target.id]?.focus();
  };
  if (!current) return null;
  return (
    <div className="nx-tabs flex flex-col gap-3">
      <div role="tablist" aria-label={label} className="nx-tablist" onKeyDown={onKey}>
        {tabs.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${t.id}`}
            aria-selected={t.id === current.id}
            aria-controls={`${base}-panel-${t.id}`}
            tabIndex={t.id === current.id ? 0 : -1}
            className="nx-tab"
            onClick={() => {
              onChange(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-panel-${current.id}`} aria-labelledby={`${base}-tab-${current.id}`} className="flex flex-col gap-3">
        {current.content}
      </div>
    </div>
  );
}
