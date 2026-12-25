"use client";

import { useEffect, useRef, useState } from "react";

/** `count`: a count the section itself states, shown beside its name. */
export type ReportSection = { id: string; label: string; count?: string };

/**
 * Wayfinding for the evidence explorer.
 *
 * An opened report is around six thousand pixels of continuous scroll -- the
 * findings board, a comparison panel, metric tiles, a request timeline, visit
 * phases, the measurement limits, five rail cards, a domain table and a request
 * log -- and it had no navigation of any kind. Reaching the cookie evidence or
 * the request log meant scrolling past everything before it and recognising it
 * on the way past, every time.
 *
 * Deliberately plain anchors. They work before hydration, they survive being
 * copied out of the address bar, and a reader with JavaScript disabled gets a
 * working table of contents rather than a row of dead buttons. The observer
 * only adds `aria-current` to whichever section is on screen.
 */
export function ReportSectionNav({ sections }: { sections: ReportSection[] }) {
  const [activeId, setActiveId] = useState<string | null>(null);
  // Which sections this report actually rendered. Several explorer sections
  // return null on their own internal evidence check -- the attribution map when
  // provenance produces no edges, visit phases when the run records none --
  // and no predicate the caller can write outside those components is exactly
  // equal to their guard. Rather than approximate them and risk an anchor that
  // scrolls nowhere, the nav asks the document. Starts as everything so the
  // pre-hydration markup is a complete table of contents, then drops whatever
  // is not there.
  const [missing, setMissing] = useState<readonly string[]>([]);
  const navRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setMissing(sections.filter((section) => !document.getElementById(section.id)).map((s) => s.id));
  }, [sections]);

  const present = sections.filter((section) => !missing.includes(section.id));

  useEffect(() => {
    if (sections.length === 0) return;
    // Reduced-motion readers get an instant jump from the browser's default
    // anchor behaviour; nothing here animates.
    const targets = sections
      .map((section) => document.getElementById(section.id))
      .filter((element): element is HTMLElement => element !== null);
    if (targets.length === 0) return;

    // Use the same measured inset for anchor jumps and the reading band.
    // On narrow screens the visit switcher can wrap to several lines.
    const bar = navRef.current?.closest<HTMLElement>(".evidence-bar");
    const grid = bar?.closest<HTMLElement>(".report-grid");
    if (!bar || !grid) return;
    let observer: IntersectionObserver | undefined;
    function measure() {
      if (!bar || !grid) return;
      const inset = getComputedStyle(bar).position === "sticky" ? bar.offsetHeight + 12 : 12;
      grid.style.setProperty("--evidence-offset", inset + "px");
      const top = Math.min(inset, Math.max(0, window.innerHeight - 1));
      const bottom = Math.floor((window.innerHeight - top) * 2 / 3);
      observer?.disconnect();
      const visible = new Set<string>();
      observer = new IntersectionObserver((entries, source) => {
        if (source !== observer) return;
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target.id);
          else visible.delete(entry.target.id);
        }
        const current = targets.find(target => visible.has(target.id));
        if (current) setActiveId(current.id);
      }, { rootMargin: `-${top}px 0px -${bottom}px 0px` });
      for (const target of targets) observer.observe(target);
    }
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(bar);
    window.addEventListener("resize", measure);
    return () => {
      resize.disconnect();
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      grid.style.removeProperty("--evidence-offset");
    };
  }, [sections]);

  // Keep the marked link in view in the horizontally scrolling nav, so the
  // reader can see where they are without dragging the strip. Only the strip
  // itself is scrolled, and only sideways: the list sits in a bar that stays
  // under the top of the window, and scrollIntoView on a link in it scrolled
  // the window too, which stopped a scroll to a section that was under way
  // (a link to the request log arrived at the domain table).
  useEffect(() => {
    const nav = navRef.current;
    if (!activeId || !nav) return;
    const link = nav.querySelector<HTMLElement>(`[href="#${CSS.escape(activeId)}"]`);
    if (!link) return;
    const strip = nav.getBoundingClientRect();
    const box = link.getBoundingClientRect();
    if (box.left < strip.left) nav.scrollLeft -= strip.left - box.left;
    else if (box.right > strip.right) nav.scrollLeft += box.right - strip.right;
  }, [activeId]);

  if (present.length === 0) return null;

  return (
    <nav className="report-section-nav" aria-label="Report sections" ref={navRef}>
      <ul>
        {present.map((section) => (
          <li key={section.id}>
            <a aria-current={section.id === activeId ? "true" : undefined} href={`#${section.id}`}>
              {section.label}
              {section.count !== undefined && <span className="report-section-count"> {section.count}</span>}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
