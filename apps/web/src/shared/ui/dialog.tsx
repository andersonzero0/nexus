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
      className={`m-auto w-full ${wide ? "max-w-2xl" : "max-w-lg"} rounded-[var(--nx-radius-lg)] border border-[var(--nx-line)] bg-[var(--nx-surface-1)] p-6 text-[var(--nx-ink-1)] shadow-[var(--nx-shadow-3)] backdrop:bg-[var(--nx-overlay)]`}
    >
      {open ? (
        <>
          <h2 id={titleId} className="mb-4 text-[length:var(--nx-text-xl)] font-semibold">
            {title}
          </h2>
          {children}
        </>
      ) : null}
    </dialog>
  );
}

// Tone comes from the status tokens (soft fill + ink that meets AA on it); the text label always carries the meaning.
const CHIP_TONES = {
  success: "border-[var(--nx-status-success)] bg-[var(--nx-status-success-soft)] text-[var(--nx-status-success-ink)]",
  danger: "border-[var(--nx-status-danger)] bg-[var(--nx-status-danger-soft)] text-[var(--nx-status-danger-ink)]",
  warning: "border-[var(--nx-status-attention)] bg-[var(--nx-status-attention-soft)] text-[var(--nx-status-attention-ink)]",
  neutral: "border-[var(--nx-line)] bg-[var(--nx-surface-2)] text-[var(--nx-ink-1)]",
} as const;

/** Descriptive chip for attributes (access level, sensitivity, "Built-in"). Statuses use `StatusMark` instead (icon + label). */
export function Chip({ tone = "neutral", children }: { tone?: keyof typeof CHIP_TONES; children: ReactNode }) {
  return <span className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${CHIP_TONES[tone]}`}>{children}</span>;
}
