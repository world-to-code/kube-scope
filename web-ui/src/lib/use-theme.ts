/**
 * useTheme — runtime theme management for KubeScope.
 *
 * Manages dark / light theme with:
 *  - localStorage persistence (key: "ks-theme")
 *  - DOM root manipulation: adds/removes `.dark` class and sets
 *    `data-theme` attribute on <html> so both Tailwind's `.dark`
 *    variant and KubeScope's `[data-theme='dark']` selector activate.
 *
 * Dark mode is the launch default (dark-first theme per design system).
 */

import { useState, useEffect } from "react";

export type Theme = "dark" | "light";

const STORAGE_KEY = "ks-theme";
const DEFAULT_THEME: Theme = "dark";

/**
 * Apply the theme to <html> by toggling the `.dark` class and
 * `data-theme` attribute.  Both selectors are needed:
 *  - `.dark` → activates Tailwind dark: variants
 *  - `[data-theme='dark']` → activates KubeScope token overrides
 */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === "dark") {
    root.classList.add("dark");
    root.setAttribute("data-theme", "dark");
  } else {
    root.classList.remove("dark");
    root.setAttribute("data-theme", "light");
  }
}

function readStoredTheme(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "dark" || stored === "light") return stored as Theme;
  } catch {
    // localStorage may be unavailable (SSR, private browsing, etc.)
  }
  return DEFAULT_THEME;
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readStoredTheme);

  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // localStorage may be unavailable
    }
  }, [theme]);

  const toggleTheme = () => setTheme((t) => (t === "dark" ? "light" : "dark"));

  return { theme, isDark: theme === "dark", toggleTheme };
}
