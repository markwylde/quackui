import { useCallback, useEffect, useState } from "react";

export type ThemeChoice = "light" | "dark" | "system";
export const THEME_KEY = "quackui.theme";

const media = () =>
  typeof window !== "undefined" && window.matchMedia
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

export function readTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

/** Puts the class for a choice on <html>. Mirrors the pre-paint script, public/theme.js. */
export function applyTheme(choice: ThemeChoice) {
  const dark = choice === "dark" || (choice === "system" && !!media()?.matches);
  document.documentElement.classList.toggle("dark", dark);
}

/** The theme choice, remembered on this device; System follows the OS as it changes. */
export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(readTheme);
  useEffect(() => {
    applyTheme(choice);
    if (choice !== "system") return;
    const m = media();
    const on = () => applyTheme("system");
    m?.addEventListener?.("change", on);
    return () => m?.removeEventListener?.("change", on);
  }, [choice]);
  const set = useCallback((c: ThemeChoice) => {
    try {
      if (c === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, c);
    } catch {}
    setChoice(c);
  }, []);
  return { choice, set };
}
