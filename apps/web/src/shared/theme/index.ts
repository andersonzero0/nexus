export type ThemePreference = "light" | "dark" | "system";

const STORAGE_KEY = "nexus.theme";

const safeGet = (): ThemePreference => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === "light" || v === "dark" || v === "system" ? v : "system";
  } catch {
    return "system";
  }
};

export function resolveTheme(pref: ThemePreference, systemDark: boolean): "light" | "dark" {
  return pref === "system" ? (systemDark ? "dark" : "light") : pref;
}

/** Applies the theme the HeroUI way: `.dark`/`.light` class and `data-theme` kept in sync on <html>. */
export function applyTheme(theme: "light" | "dark", root: HTMLElement = document.documentElement): void {
  root.classList.remove("light", "dark");
  root.classList.add(theme);
  root.dataset["theme"] = theme;
  root.style.colorScheme = theme;
}

export function getThemePreference(): ThemePreference {
  return safeGet();
}

const listeners = new Set<() => void>();
/** `useSyncExternalStore` subscription so every theme control (shell button, Settings) shows the same preference. */
export function subscribeThemePreference(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function setThemePreference(pref: ThemePreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* storage unavailable: preference lasts for this page only */
  }
  initTheme();
  for (const l of listeners) l();
}

/** Applies the stored preference and follows OS changes while the preference is `system`. */
export function initTheme(): void {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  applyTheme(resolveTheme(safeGet(), mq.matches));
  mq.onchange = () => {
    applyTheme(resolveTheme(safeGet(), mq.matches));
  };
}
