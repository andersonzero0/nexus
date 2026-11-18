import { useEffect, useRef } from "react";
import { CREATE_ORDER, getKind, type RegisteredKind } from "../registry";

export interface CreateSpot {
  /** Where the menu opens (screen px) and where the new block will be placed (flow coordinates). */
  readonly screen: { x: number; y: number };
  readonly flow: { x: number; y: number };
}

/** Popover at the click spot listing every block kind of the registry; reserved kinds are shown disabled with a hint. */
export function CreateMenu({ spot, onPick, onClose }: { spot: CreateSpot | null; onPick: (kind: RegisteredKind) => void; onClose: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!spot) return;
    first.current?.focus();
    const onDown = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest("[data-create-menu]")) onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
    };
  }, [spot, onClose]);
  if (!spot) return null;
  const left = Math.max(8, Math.min(spot.screen.x, window.innerWidth - 240));
  const top = Math.max(8, Math.min(spot.screen.y, window.innerHeight - 200));
  return (
    <div
      data-create-menu
      role="menu"
      aria-label="Create"
      className="nx-menu"
      style={{ position: "fixed", left, top, zIndex: "var(--nx-z-popover)", minWidth: 220 }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      {CREATE_ORDER.map((kind, i) => {
        const def = getKind(kind);
        if (!def) return null;
        const available = def.available();
        const Icon = def.icon;
        return (
          <button
            key={kind}
            ref={i === 0 ? first : undefined}
            type="button"
            role="menuitem"
            className="nx-menu-item"
            aria-disabled={!available}
            data-kind={kind}
            onClick={() => {
              if (available) onPick(kind);
            }}
          >
            <Icon size="sm" />
            <span>{def.label}</span>
            {!available && def.unavailableHint ? <span className="nx-menu-hint">{def.unavailableHint}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
