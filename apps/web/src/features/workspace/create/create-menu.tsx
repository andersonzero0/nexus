import { useEffect, useRef } from "react";
import { PlugIcon } from "../../../shared/ui/icons";
import { CREATE_ORDER, getKind, type RegisteredKind } from "../registry";

export interface CreateSpot {
  /** Where the menu opens (screen px) and where the new block will be placed (flow coordinates). */
  readonly screen: { x: number; y: number };
  readonly flow: { x: number; y: number };
  /** Set by the palette ("New machine"): skip the menu and open this kind's quick form at once. */
  readonly kind?: RegisteredKind | "models";
  /** Set by drag-to-empty (FR-050): the agent whose line was dropped here; the menu lists only compatible kinds. */
  readonly connectFrom?: string;
}

export type CreatePick = RegisteredKind | "models";

/**
 * Popover at the click spot listing every block kind of the registry; reserved kinds are shown disabled with a hint. With
 * `connectFrom` it is filtered to the kinds an agent line can end on ("New machine", "New manual resource").
 */
export function CreateMenu({ spot, onPick, onClose }: { spot: CreateSpot | null; onPick: (kind: CreatePick) => void; onClose: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!spot) return;
    first.current?.focus();
    const onDown = (e: PointerEvent): void => {
      if (!(e.target as HTMLElement).closest("[data-create-menu]")) onClose();
    };
    document.addEventListener("pointerdown", onDown, true); // capture: the canvas pane stops pointer events from bubbling
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [spot, onClose]);
  if (!spot) return null;
  const connecting = spot.connectFrom !== undefined;
  const kinds = CREATE_ORDER.filter((k) => !connecting || getKind(k)?.canConnectFrom("agent"));
  const left = Math.max(8, Math.min(spot.screen.x, window.innerWidth - 240));
  const top = Math.max(8, Math.min(spot.screen.y, window.innerHeight - 260));
  const items: Array<{ kind: CreatePick; label: string; Icon: NonNullable<ReturnType<typeof getKind>>["icon"]; available: boolean; hint?: string | undefined }> = kinds.flatMap((kind) => {
    const def = getKind(kind);
    if (!def) return [];
    const label = connecting ? `New ${def.label.toLowerCase()}` : def.label;
    return [{ kind, label, Icon: def.icon, available: def.available(), hint: def.unavailableHint }];
  });
  // a model connection is not a block; it lives in the Models panel (and inline in agent creation)
  if (!connecting) items.splice(3, 0, { kind: "models", label: "Model connection", Icon: PlugIcon, available: true });
  return (
    <div
      data-create-menu
      role="menu"
      aria-label={connecting ? "Create and connect" : "Create"}
      className="nx-menu"
      style={{ position: "fixed", left, top, zIndex: "var(--nx-z-popover)", minWidth: 220 }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      {items.map(({ kind, label, Icon, available, hint }, i) => (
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
          <span>{label}</span>
          {!available && hint ? <span className="nx-menu-hint">{hint}</span> : null}
        </button>
      ))}
    </div>
  );
}
