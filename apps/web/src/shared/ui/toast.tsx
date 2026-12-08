import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/** Minimal toast with one optional action (Undo). HeroUI v3 offers no toast primitive we could verify, so this stays tiny and token-styled. */
export interface ToastOptions {
  readonly message: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly durationMs?: number;
}
interface Active extends ToastOptions {
  readonly id: number;
}

const ToastContext = createContext<((t: ToastOptions) => void) | null>(null);
export const UNDO_MS = 8000;

export function useToast(): (t: ToastOptions) => void {
  const show = useContext(ToastContext);
  if (!show) throw new Error("useToast must be used inside <ToastProvider>");
  return show;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Active | null>(null);
  const seq = useRef(0);
  const show = useCallback((t: ToastOptions) => {
    seq.current += 1;
    setToast({ ...t, id: seq.current });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => {
      setToast((cur) => (cur?.id === toast.id ? null : cur));
    }, toast.durationMs ?? UNDO_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [toast]);
  const value = useMemo(() => show, [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div aria-live="polite" role="status" className="pointer-events-none fixed bottom-4 left-1/2 flex -translate-x-1/2 justify-center" style={{ zIndex: "var(--nx-z-toast)" }}>
        {toast ? (
          <div data-testid="toast" className="pointer-events-auto flex items-center gap-3 px-4 py-2 text-sm" style={{ borderRadius: "var(--nx-radius-pill)", background: "var(--nx-ink-1)", color: "var(--nx-surface-1)", boxShadow: "var(--nx-shadow-3)" }}>
            <span>{toast.message}</span>
            {toast.actionLabel && toast.onAction ? (
              <button
                type="button"
                className="rounded-[var(--nx-radius-pill)] px-2 py-1 font-medium underline underline-offset-2"
                onClick={() => {
                  toast.onAction?.();
                  setToast(null);
                }}
              >
                {toast.actionLabel}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </ToastContext.Provider>
  );
}
