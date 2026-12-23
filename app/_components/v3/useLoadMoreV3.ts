import { useEffect, useRef } from "react";

/** Rows are inserted before the button. Return to the first appended link,
 * unless the reader moved elsewhere while the request was in flight. */
export function useLoadMoreV3<T extends HTMLElement>(count: number, loading: boolean, load: () => void) {
  const rows = useRef<T>(null);
  const button = useRef<HTMLButtonElement>(null);
  const fallback = useRef<HTMLElement>(null);
  const pending = useRef<{ index: number; source: HTMLButtonElement } | null>(null);

  useEffect(() => {
    if (loading || !pending.current) return;
    const { index, source } = pending.current;
    pending.current = null;
    const active = source.ownerDocument.activeElement;
    if (active === source || (!source.isConnected && active === source.ownerDocument.body)) {
      const firstNewLink = rows.current?.children[index]?.querySelector("a");
      if (firstNewLink) firstNewLink.focus();
      else if (!source.isConnected) fallback.current?.focus();
    }
  }, [count, loading]);

  return {
    rows,
    fallback,
    trigger: {
      ref: button,
      "aria-disabled": loading,
      onClick() {
        if (loading) return;
        if (button.current) pending.current = { index: count, source: button.current };
        load();
      }
    }
  };
}
