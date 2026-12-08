import { useEffect, useRef, type ReactNode } from "react";

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Modal drawer from the left edge (narrow screens): focus moves in, Tab stays inside, Escape or the backdrop closes it, focus returns to `returnFocus`. */
export function NavDrawer({ open, onClose, returnFocus, children }: { open: boolean; onClose: () => void; returnFocus: React.RefObject<HTMLElement | null>; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const restore = returnFocus.current;
    panel.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => { restore?.focus(); };
  }, [open, returnFocus]);
  if (!open) return null;
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const nodes = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  return (
    <div className="fixed inset-0 flex" style={{ zIndex: "var(--nx-z-panel)" }}>
      <div aria-hidden="true" className="absolute inset-0" style={{ background: "var(--nx-overlay)" }} onClick={onClose} />
      <div ref={panel} role="dialog" aria-modal="true" aria-label="Navigation" onKeyDown={onKeyDown} className="relative flex h-full w-[min(20rem,85vw)] flex-col bg-[var(--nx-sidebar-bg)]" style={{ boxShadow: "var(--nx-shadow-3)" }}>
        {children}
      </div>
    </div>
  );
}
