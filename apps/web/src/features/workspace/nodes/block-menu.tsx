import { useEffect, useRef, useState } from "react";
import { DeleteIcon, MoreIcon } from "../../../shared/ui/icons";
import { useWorkspaceActions } from "../actions";
import type { Block } from "../model/types";

/** Whether the platform lets the person delete this block from the canvas (resources other than manual ones follow their origin). */
export const isDeletable = (b: Block): boolean => b.kind !== "resource" || b.originKind === "manual";

/** ⋯ menu of a block. Deleting always goes through the existing confirmation; the block disappears only when server data drops it. */
export function BlockMenu({ block }: { block: Block }) {
  const { requestDelete } = useWorkspaceActions();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    first.current?.focus();
    const onDown = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  if (!isDeletable(block)) return null;
  return (
    <div ref={root} className="nodrag nopan nx-block-menu">
      <button
        type="button"
        className="nx-icon-button"
        aria-label={`Actions for ${block.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        <MoreIcon />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={`Actions for ${block.name}`}
          className="nx-menu"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
            }
          }}
        >
          <button
            ref={first}
            type="button"
            role="menuitem"
            className="nx-menu-item"
            onClick={() => {
              setOpen(false);
              requestDelete(block);
            }}
          >
            <DeleteIcon size="sm" />
            Delete…
          </button>
        </div>
      ) : null}
    </div>
  );
}
