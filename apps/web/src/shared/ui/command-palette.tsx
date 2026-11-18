import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Dialog } from "./dialog";
import { SearchIcon } from "./icons";

export interface PaletteItem {
  readonly id: string;
  readonly label: string;
  /** Secondary text (kind, status). */
  readonly hint?: string;
  readonly group: string;
  readonly onSelect: () => void;
}

/** Case-insensitive match of every typed word against label + hint; stable order, groups preserved. */
export function filterItems(items: readonly PaletteItem[], query: string): PaletteItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  return items.filter((i) => {
    const hay = `${i.label} ${i.hint ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * Command palette (Ctrl/⌘+K): jump to any item by name, plus "New …" actions supplied by the caller. Combobox pattern:
 * the input keeps focus, arrows move the active option, Enter runs it, Esc closes.
 */
export function CommandPalette({ open, onClose, items, title = "Search the workspace" }: { open: boolean; onClose: () => void; items: readonly PaletteItem[]; title?: string }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const results = useMemo(() => filterItems(items, query), [items, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const t = setTimeout(() => input.current?.focus(), 0);
    return () => {
      clearTimeout(t);
    };
  }, [open]);

  const run = (item: PaletteItem | undefined): void => {
    if (!item) return;
    onClose();
    item.onSelect();
  };
  const activeItem = results[Math.min(active, results.length - 1)];
  const groups = [...new Set(results.map((r) => r.group))];

  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <div className="nx-field flex items-center gap-2 px-3 py-2">
          <SearchIcon />
          <input
            ref={input}
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeItem ? `${listId}-${activeItem.id}` : undefined}
            aria-label="Search by name"
            className="w-full bg-transparent outline-none"
            placeholder="Type a name…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(activeItem);
              }
            }}
          />
        </div>
        <div id={listId} role="listbox" aria-label="Results" className="flex max-h-72 flex-col gap-2 overflow-auto">
          {results.length === 0 ? (
            <p role="status" className="p-2 text-sm text-[var(--nx-ink-2)]">
              Nothing matches “{query}”.
            </p>
          ) : (
            groups.map((g) => (
              <div key={g} role="group" aria-label={g} className="flex flex-col gap-0.5">
                <p className="px-2 text-xs uppercase tracking-wide text-[var(--nx-ink-2)]" aria-hidden="true">
                  {g}
                </p>
                {results
                  .filter((r) => r.group === g)
                  .map((r) => (
                    <div
                      key={r.id}
                      id={`${listId}-${r.id}`}
                      role="option"
                      aria-selected={r === activeItem}
                      className="flex cursor-pointer items-baseline justify-between gap-3 rounded-[var(--nx-radius-md)] px-2 py-1.5 aria-selected:bg-[var(--nx-accent-soft)]"
                      onMouseMove={() => {
                        setActive(results.indexOf(r));
                      }}
                      onClick={() => {
                        run(r);
                      }}
                    >
                      <span>{r.label}</span>
                      {r.hint ? <span className="text-xs text-[var(--nx-ink-2)]">{r.hint}</span> : null}
                    </div>
                  ))}
              </div>
            ))
          )}
        </div>
      </div>
    </Dialog>
  );
}
