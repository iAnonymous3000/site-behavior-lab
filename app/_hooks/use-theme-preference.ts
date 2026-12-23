"use client";

import { useEffect, useRef, useState } from "react";

export type ResolvedTheme = "light" | "dark";

const query = "(prefers-color-scheme: dark)";

function explicitTheme(value: string | null | undefined): ResolvedTheme | null {
  return value === "light" || value === "dark" ? value : null;
}

function readExplicitTheme(): ResolvedTheme | null {
  try {
    return explicitTheme(localStorage.getItem("sbl-theme"));
  } catch {
    return explicitTheme(document.documentElement.dataset.theme);
  }
}

function applyPreference(choice: ResolvedTheme | null, dark: boolean): ResolvedTheme {
  if (choice) document.documentElement.dataset.theme = choice;
  else delete document.documentElement.dataset.theme;
  return choice ?? (dark ? "dark" : "light");
}

/** Switching back to the device colour restores automatic changes in every tab. */
export function useThemePreference(): {
  theme: ResolvedTheme | null;
  toggleTheme: () => void;
} {
  const [theme, setTheme] = useState<ResolvedTheme | null>(null);
  const choice = useRef<ResolvedTheme | null>(null);

  useEffect(() => {
    const media = window.matchMedia(query);
    const syncSystemTheme = () => setTheme(applyPreference(choice.current, media.matches));
    const syncStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== "sbl-theme") return;
      if (event.storageArea !== window.localStorage) return;
      choice.current = readExplicitTheme();
      syncSystemTheme();
    };
    choice.current = readExplicitTheme();
    syncSystemTheme();
    media.addEventListener("change", syncSystemTheme);
    window.addEventListener("storage", syncStorage);
    return () => {
      media.removeEventListener("change", syncSystemTheme);
      window.removeEventListener("storage", syncStorage);
    };
  }, []);

  function toggleTheme(): void {
    if (theme === null) return;
    const dark = window.matchMedia(query).matches;
    const next = theme === "dark" ? "light" : "dark";
    choice.current = next === (dark ? "dark" : "light") ? null : next;
    setTheme(applyPreference(choice.current, dark));
    try {
      if (choice.current) {
        localStorage.setItem("sbl-theme", next);
      } else {
        localStorage.removeItem("sbl-theme");
      }
    } catch {
      // The in-memory choice still works when browser storage is disabled.
    }
  }

  return { theme, toggleTheme };
}
