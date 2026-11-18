import { useEffect, useRef, type ReactNode } from "react";

/** A small non-modal panel at the click spot holding one quick-create form. Esc cancels (nothing is created). */
export function QuickPopover({ screen, label, onCancel, children }: { screen: { x: number; y: number }; label: string; onCancel: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.querySelector<HTMLElement>("input, select, button")?.focus();
  }, []);
  const left = Math.max(8, Math.min(screen.x, window.innerWidth - 400));
  const top = Math.max(8, Math.min(screen.y, window.innerHeight - 380));
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="false"
      aria-label={label}
      data-testid="quick-create"
      className="nx-card"
      style={{ position: "fixed", left, top, width: 380, maxWidth: "calc(100vw - 16px)", maxHeight: "calc(100vh - 16px)", overflow: "auto", padding: "var(--nx-space-4)", zIndex: "var(--nx-z-popover)" }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      {children}
    </div>
  );
}
