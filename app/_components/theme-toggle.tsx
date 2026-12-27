"use client";

import { useThemePreference } from "../_hooks/use-theme-preference";

/**
 * The one theme control, shared by the app shell and report permalinks.
 *
 * The server cannot know the visitor's OS colour preference, so the resolved theme
 * is null until the hook's effect runs. During that window the control must not
 * claim a direction: an OS-dark visitor previously saw a moon and "Switch to dark"
 * on an already-dark page. Naming the unresolved state keeps the button honest
 * without diverging from the server-rendered HTML.
 */
export function ThemeToggle() {
  const { theme, toggleTheme } = useThemePreference();

  return (
    <button
      className="icon-button"
      disabled={theme === null}
      type="button"
      onClick={toggleTheme}
      aria-label={
        theme === "dark"
          ? "Switch to light colour theme"
          : theme === "light"
            ? "Switch to dark colour theme"
            : "Switch colour theme"
      }
    >
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20"
        fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        {theme === "dark" ? <>
          <circle cx="10" cy="10" r="4" />
          <path d="M10 1v2m0 14v2M1 10h2m14 0h2M3.6 3.6 5 5m10 10 1.4 1.4M3.6 16.4 5 15M15 5l1.4-1.4" />
        </> : theme === "light" ?
          <path strokeLinejoin="round" d="M8 2a8 8 0 1 0 10 10A8 8 0 0 1 8 2Z" /> :
          <circle cx="10" cy="10" r="7" />}
      </svg>
    </button>
  );
}
