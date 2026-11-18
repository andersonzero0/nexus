import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/**
 * Screen-reader announcements for canvas changes (FR-027). One polite live region, throttled to at most one message per
 * `POLITE_GAP_MS` — messages arriving in between are coalesced ("3 changes: a; b; c") — and one assertive region for failures.
 * Both regions carry `data-live-announcer` (axe and E2E exclude them).
 */
export const POLITE_GAP_MS = 1500;

export interface Announcer {
  polite: (message: string) => void;
  assertive: (message: string) => void;
}

const AnnouncerContext = createContext<Announcer | null>(null);

export function useAnnounce(): Announcer {
  const a = useContext(AnnouncerContext);
  if (!a) throw new Error("useAnnounce must be used inside <AnnouncerProvider>");
  return a;
}

/** Joins queued messages into one sentence the first time, so a burst reads as a summary. */
export function coalesce(messages: readonly string[]): string {
  if (messages.length <= 1) return messages[0] ?? "";
  return `${String(messages.length)} changes: ${messages.join("; ")}`;
}

const REGION_STYLE = { position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0, zIndex: "var(--nx-z-announcer)" } as const;

export function AnnouncerProvider({ children }: { children: ReactNode }) {
  const [polite, setPolite] = useState("");
  const [assertive, setAssertive] = useState("");
  const queue = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastSpoken = useRef(Number.NEGATIVE_INFINITY);

  const flush = useCallback(() => {
    timer.current = undefined;
    if (queue.current.length === 0) return;
    const text = coalesce(queue.current);
    queue.current = [];
    lastSpoken.current = Date.now();
    // Alternate a trailing zero-width space so repeating the same sentence is still announced.
    setPolite((prev) => (prev === text ? `${text}\u200b` : text));
  }, []);

  const api = useMemo<Announcer>(
    () => ({
      polite(message) {
        if (!message) return;
        queue.current.push(message);
        if (timer.current !== undefined) return;
        const wait = Math.max(0, lastSpoken.current + POLITE_GAP_MS - Date.now());
        timer.current = setTimeout(flush, wait);
      },
      assertive(message) {
        if (!message) return;
        setAssertive((prev) => (prev === message ? `${message}\u200b` : message));
      },
    }),
    [flush],
  );

  useEffect(
    () => () => {
      if (timer.current !== undefined) clearTimeout(timer.current);
    },
    [],
  );

  return (
    <AnnouncerContext.Provider value={api}>
      {children}
      <div data-live-announcer="polite" role="status" aria-live="polite" aria-atomic="true" style={REGION_STYLE}>
        {polite}
      </div>
      <div data-live-announcer="assertive" role="alert" aria-live="assertive" aria-atomic="true" style={REGION_STYLE}>
        {assertive}
      </div>
    </AnnouncerContext.Provider>
  );
}
