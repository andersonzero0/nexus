import { useEffect, useId, useRef, type ReactNode } from "react";

/** Accessible modal built on the native <dialog>: focus trap, Esc to close, labelled by its title. */
export function Dialog({ open, title, onClose, children, wide = false }: { open: boolean; title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId(); // unique per dialog: a grant dialog can open on top of an access dialog
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className={`m-auto w-full ${wide ? "max-w-2xl" : "max-w-lg"} rounded-[var(--nx-radius-md)] border border-separator bg-background p-6 text-foreground backdrop:bg-black/40`}
    >
      {open ? (
        <>
          <h2 id={titleId} className="mb-4 text-lg font-semibold">
            {title}
          </h2>
          {children}
        </>
      ) : null}
    </dialog>
  );
}

// Text stays at foreground colour (AA contrast on any theme); the tone is carried by the border and the label itself.
const CHIP_TONES = {
  success: "border border-success text-foreground",
  danger: "border border-danger text-foreground",
  warning: "border border-warning text-foreground",
  neutral: "border border-separator text-foreground",
} as const;

/** Status chip: colour is never the only signal — the text label always carries the meaning. */
export function Chip({ tone = "neutral", children }: { tone?: keyof typeof CHIP_TONES; children: ReactNode }) {
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${CHIP_TONES[tone]}`}>{children}</span>;
}
