"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { BROWSER_PROFILE_LABELS } from "@/lib/v3/browser-plans";
import { scanShareNotice } from "@/lib/known-site-evidence";
import type { V3ClientScanBody } from "@/lib/v3/client-urls";
import { distinctV3ComparisonAxes } from "@/lib/v3/comparison-limits";

/** The two forms describe the effective request, without any credentials.
 * Only an explicit activation of the last button may submit a paid visit. */
export function VisitReview({
  plan, maxAgeDays, removed, disabled, onConfirm, onBack, previousHref, children
}: {
  plan: V3ClientScanBody;
  maxAgeDays: number | null;
  removed: boolean;
  disabled: boolean;
  onConfirm: () => void;
  onBack: () => void;
  previousHref?: string | null;
  children?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
  }, []);
  const axes = distinctV3ComparisonAxes(plan.comparisons, plan);
  const count = axes.length + 1;
  const hasPath = new URL(plan.url).pathname !== "/";
  const gpc = plan.gpcEnabled ? "on" : "off";
  return (
    <section className="visit-review" aria-labelledby="visit-heading">
      <h2 id="visit-heading" ref={heading} tabIndex={-1}>Review your visit</h2>
      <p className="visit-review-target" dir="ltr">{plan.url}</p>
      {removed && <p>The query and fragment were removed from this plan.</p>}
      {hasPath && <p className="visit-review-path">
        <strong>The scanner will receive this site and path.</strong> Anyone with the report link may see them.
        Remove names, case numbers and other private details before starting.{" "}
        <button type="button" onClick={onBack}>Edit address</button>
      </p>}
      <p><strong>{count === 1 ? "One visit" : `${count} isolated visits`}</strong> in headless Chromium using a {plan.device} profile.
        {" "}{BROWSER_PROFILE_LABELS[plan.region]}. These settings do not guarantee the location of the scanner.</p>
      <ul>
        <li>Lead visit with Global Privacy Control {gpc}. The scanner may also open a linked privacy policy.</li>
        {axes.map(axis => (
          <li key={axis}>{axis === "gpc"
            ? "Separate visit with Global Privacy Control on."
            : `Separate visit with simulated Brave Shields (${axis === "shields-aggressive" ? "aggressive" : "standard"}) and Global Privacy Control ${gpc}.`}</li>
        ))}
      </ul>
      <p>The scanner records requests, cookie names, storage keys and script signals.
        It scrolls and observes consent controls without clicking them.
        {" "}{plan.activeInputProbe
          ? "It types synthetic values in eligible fields. A page can send those values or act on them immediately."
          : "Typing is off. This visit cannot test whether a form sends text before submission."}</p>
      <p>If the browser disconnects, the scanner can repeat {count === 1 ? "the visit" : "all visits"} once.
        {" "}{scanShareNotice(maxAgeDays)} Downloads can outlast the link.</p>
      {previousHref && <p>
        A new report will replace your last result in this tab.{" "}
        <a href={previousHref} target="_blank" rel="noreferrer">Open the previous report in a new tab</a>{" "}
        to save it before the unlisted link expires.
      </p>}
      {children}
      <div className="visit-review-actions">
        <button className="visit-review-confirm" type="button" disabled={disabled} onClick={onConfirm}>
          Start {count} {count === 1 ? "visit" : "visits"}
        </button>
        <button className="visit-review-back" type="button" onClick={onBack}>Back to address</button>
      </div>
    </section>
  );
}
