import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { CloseIcon } from "../../../shared/ui/icons";

export const PANEL_MIN = 320;
export const PANEL_MAX = 1200;
export const clampPanelWidth = (w: number): number => Math.max(PANEL_MIN, Math.min(PANEL_MAX, Math.round(w)));

/**
 * Right-docked, resizable host of the machine panel, agent card, resource panel and models panel (FR-045..047). It overlays the
 * canvas: opening, resizing or closing never changes the viewport or the selection. `Esc` closes it and focus goes back to the
 * block it was opened from (the caller does that in `onClose`).
 */
export function SidePanel({ label, testId, dataId, width, onWidth, onClose, maximized = false, onRestore, children }: { label: string; testId: string; dataId?: string | undefined; width: number; onWidth: (w: number) => void; onClose: () => void; maximized?: boolean; onRestore?: (() => void) | undefined; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const drag = useRef<{ startX: number; startW: number } | null>(null);
  useEffect(() => {
    // keyboard users land in the panel when it opens
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if ((e.target as HTMLElement).closest("dialog, [role='menu'], [role='listbox']")) return;
    e.stopPropagation();
    if (maximized && onRestore) onRestore();
    else onClose();
  };
  const onHandleDown = (e: PointerEvent<HTMLDivElement>): void => {
    drag.current = { startX: e.clientX, startW: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onHandleMove = (e: PointerEvent<HTMLDivElement>): void => {
    if (!drag.current) return;
    onWidth(clampPanelWidth(drag.current.startW + (drag.current.startX - e.clientX)));
  };
  const onHandleKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const step = e.shiftKey ? 80 : 20;
    if (e.key === "ArrowLeft") onWidth(clampPanelWidth(width + step));
    else if (e.key === "ArrowRight") onWidth(clampPanelWidth(width - step));
    else return;
    e.preventDefault();
  };

  return (
    <aside ref={ref} tabIndex={-1} aria-label={label} data-testid={testId} data-id={dataId} className="nx-side-panel" style={{ width: maximized ? "100%" : `min(${String(width)}px, 100%)` }} onKeyDown={onKeyDown}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
        aria-valuemin={PANEL_MIN}
        aria-valuemax={PANEL_MAX}
        aria-valuenow={width}
        tabIndex={0}
        className="nx-side-handle"
        onPointerDown={onHandleDown}
        onPointerMove={onHandleMove}
        onPointerUp={() => {
          drag.current = null;
        }}
        onKeyDown={onHandleKey}
      />
      <div className="nx-side-body">
        <button type="button" className="nx-icon-button nx-side-close" aria-label="Close panel" onClick={onClose}>
          <CloseIcon />
        </button>
        {children}
      </div>
    </aside>
  );
}
