"use client";

import { useEffect } from "react";

/** Best effort only. Page exits still clear the tab, even when the browser skips its warning. */
export function useLeaveWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty || typeof window === "undefined") return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
}
