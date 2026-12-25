"use client";

import { useState } from "react";
import { useLeaveWarning } from "@/app/investigate/use-leave-warning";
import styles from "@/app/v3/v3.module.css";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "@/lib/report-resource-limits";
import type { V3LiveScanResult } from "@/lib/v3/client-scan";
import { downloadReportFile, formatUtcTimestamp } from "./report-files";

// Only the validated, public live receipt reaches this action. Save that
// report object intact, without the envelope or the reader's interpretation.
export function LiveReportActions({ href, result, previous = false }: {
  href: string;
  result: V3LiveScanResult;
  previous?: boolean;
}) {
  const { report, expiresAt } = result;
  const [kept, setKept] = useState(false);
  const [copy, setCopy] = useState<"idle" | "busy" | "copied" | "manual">("idle");
  const [save, setSave] = useState("");
  // Browsers do not tell us whether a download was kept or cancelled.
  // Only a completed copy or explicit confirmation clears the exit warning.
  useLeaveWarning(!kept && copy !== "copied");

  async function copyLink() {
    if (copy === "busy") return;
    setCopy("busy");
    try {
      await navigator.clipboard.writeText(new URL(href, window.location.origin).href);
      setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }
  function saveEvidence() {
    try {
      const file = new Blob([JSON.stringify(report)], { type: "application/json" });
      if (file.size > BROWSER_V3_SCAN_RESPONSE_MAX_BYTES) {
        setSave("This file exceeds the 32 MiB reader limit. Copy the link before leaving.");
        return;
      }
      downloadReportFile(file, `site-behavior-lab-${report.reportId}.json`);
      setSave("Download requested. Check that the JSON file was saved before leaving.");
    } catch {
      setSave("The download could not start. Copy the link or open the permalink and save the JSON there.");
    }
  }
  return (
    <section className={styles.receipt} aria-label="Save this report">
      <p role="status"><strong>{previous ? "Previous report" : "Report ready"} · <bdi>{report.canonicalDomain}</bdi></strong></p>
      <p>Anyone with the unlisted link can read this report until{" "}
        <time dateTime={expiresAt}>{formatUtcTimestamp(expiresAt)}</time>. Saved copies can outlast the link.
        The address bar points to the form.</p>
      <div className={styles.actionsRow}>
        <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={saveEvidence}>
          Save evidence (JSON)
        </button>
        <button type="button" className={styles.btn} onClick={copyLink} aria-disabled={copy === "busy"}>
          Copy unlisted link
        </button>
        <a className={styles.btn} href={href} target="_blank" rel="noreferrer">
          Open permalink<span className="visually-hidden"> (opens in a new tab)</span>
        </a>
      </div>
      <div role="status">
        {save && <p>{save}</p>}
        {copy === "copied" && <p>Unlisted link copied.</p>}
        {copy === "manual" && <p>Copying failed. Select and copy the link below.</p>}
      </div>
      {copy === "manual" && (
        <input className={styles.input} aria-label="Unlisted link" readOnly
          value={new URL(href, window.location.origin).href} onFocus={event => event.currentTarget.select()} />
      )}
      {copy !== "copied" && (
        <label className={styles.checkboxLabel}>
          <input type="checkbox" checked={kept} onChange={event => setKept(event.target.checked)} />
          I saved the file or link. Skip the exit warning.
        </label>
      )}
    </section>
  );
}
