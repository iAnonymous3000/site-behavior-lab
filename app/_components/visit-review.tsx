"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { scanShareNotice } from "@/lib/known-site-evidence";
import type { V3ClientScanBody } from "@/lib/v3/client-urls";
import { distinctV3ComparisonAxes } from "@/lib/v3/comparison-limits";
import styles from "./visit-review.module.css";

const profiles = {
  auto: "English (US), New York time",
  "us-east": "English (US), New York time",
  "eu-central": "German, Berlin time",
  "ap-northeast": "Japanese, Tokyo time"
};

/** The two forms describe the effective request, without any credentials.
 * Only an explicit activation of the last button may submit a paid visit. */
export function VisitReview({
  plan, maxAgeDays, removed, disabled, onConfirm, onBack, children
}: {
  plan: V3ClientScanBody;
  maxAgeDays: number | null;
  removed: boolean;
  disabled: boolean;
  onConfirm: () => void;
  onBack: () => void;
  children?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
  }, []);
  const axes = distinctV3ComparisonAxes(plan.comparisons, plan);
  const count = axes.length + 1;
  const gpc = plan.gpcEnabled ? "on" : "off";
  return (
    <section className={styles.review} aria-labelledby="visit-heading">
      <h2 id="visit-heading" ref={heading} tabIndex={-1}>Review your visit</h2>
      <p className={styles.target} dir="ltr">{plan.url}</p>
      {removed && <p>The query and fragment were removed before sending this address.</p>}
      <p><strong>{count === 1 ? "One visit" : `${count} isolated visits`}</strong> in headless Chromium using a {plan.device} profile.
        {" "}{profiles[plan.region]}. These settings do not guarantee the location of the scanner.</p>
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
      {children}
      <div className={styles.actions}>
        <button className={styles.confirm} type="button" disabled={disabled} onClick={onConfirm}>
          Start {count} {count === 1 ? "visit" : "visits"}
        </button>
        <button className={styles.back} type="button" onClick={onBack}>Back to address</button>
      </div>
    </section>
  );
}
