import { useSyncExternalStore } from "react";
import { getThemePreference, subscribeThemePreference, type ThemePreference } from ".";

/** The stored theme preference, kept in sync across every control that changes it. */
export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribeThemePreference, getThemePreference, () => "system");
}
