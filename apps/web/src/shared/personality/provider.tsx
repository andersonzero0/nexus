import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { readPersonality, writePersonality } from "./schema";

export interface Personality {
  /** The person's switch. */
  readonly enabled: boolean;
  /** enabled AND not in forced-colours mode: what slots obey. */
  readonly effective: boolean;
  readonly reducedMotion: boolean;
  readonly setEnabled: (enabled: boolean) => void;
}

const OFF: Personality = { enabled: false, effective: false, reducedMotion: true, setEnabled: () => undefined };
const PersonalityContext = createContext<Personality>(OFF);
export const usePersonality = (): Personality => useContext(PersonalityContext);

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query).matches : false));
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = (): void => {
      setMatches(mq.matches);
    };
    on();
    mq.addEventListener("change", on);
    return () => {
      mq.removeEventListener("change", on);
    };
  }, [query]);
  return matches;
}

/** Gates every character and sticker: the switch (default on) AND not `forced-colors: active`; tracks reduced motion. */
export function PersonalityProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabledState] = useState(() => readPersonality().enabled);
  const forced = useMedia("(forced-colors: active)");
  const reducedMotion = useMedia("(prefers-reduced-motion: reduce)");
  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    writePersonality({ enabled: next });
  }, []);
  const value = useMemo<Personality>(() => ({ enabled, effective: enabled && !forced, reducedMotion, setEnabled }), [enabled, forced, reducedMotion, setEnabled]);
  return <PersonalityContext.Provider value={value}>{children}</PersonalityContext.Provider>;
}
