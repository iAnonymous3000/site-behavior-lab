"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { LatestClientOperation } from "@/lib/client-fetch-policy";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "@/lib/report-resource-limits";
import { label, openInspectionFile, type InspectionFile } from "@/lib/v3/inspect";
import { VisitInspector, VisitReviewBoundary, VisitSwitch, SavedComparison } from "./inspector";
import s from "./investigate.module.css";

const maxMiB = BROWSER_V3_SCAN_RESPONSE_MAX_BYTES / 1024 ** 2;

function FileButton({ title, busy, onOpen }: { title: string; busy: boolean; onOpen: (file: File) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  return <>
    <input hidden ref={picker} type="file" accept=".json,application/json" autoComplete="off"
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) onOpen(file);
      }} />
    <button type="button" disabled={busy} onClick={() => picker.current?.click()}>{title}</button>
  </>;
}

function FileDetails({ file, kind }: { file: InspectionFile; kind: string }) {
  const [expected, setExpected] = useState("");
  const date = new Date(file.report.scannedAt);
  const recorded = Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 19).replace("T", " ") + " UTC" : "Time unknown";
  const check = expected.trim().toLowerCase();
  return <div className={s.file}>
    <div>
      <div className={s.kicker}>{kind}</div>
      <h2 dir="ltr">{label(file.report.canonicalDomain)}</h2>
      <div className={s.muted}>{recorded} · {label(file.report.provenance.scannerVersion)}</div>
    </div>
    <details>
      <summary>Check SHA-256</summary>
      <code>{file.sha256}</code>
      <label>Expected digest from a trusted source
        <input type="text" value={expected} placeholder="64 hexadecimal characters" spellCheck={false}
          autoComplete="off" maxLength={128} autoCapitalize="off" onChange={e => setExpected(e.currentTarget.value)} />
      </label>
      <div role="status">{!check ? "" : !/^[a-f0-9]{64}$/.test(check) ? "Enter a complete SHA-256 digest."
        : check === file.sha256 ? "Digest matches." : "Digest mismatch. Check the original file."}</div>
      <div className={s.muted}>This checks the original bytes. It cannot verify who made the report or what happened.</div>
    </details>
  </div>;
}

export function InspectionDesk({ example }: { example: InspectionFile | null }) {
  const [operation] = useState(() => new LatestClientOperation());
  const [first, setFirst] = useState(example);
  const [second, setSecond] = useState<InspectionFile | null>(null);
  const [revision, setRevision] = useState(0);
  const [visit, setVisit] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const reset = useCallback((file: InspectionFile | null = null) => {
    operation.cancel();
    setFirst(file);
    setSecond(null);
    setVisit(0);
    setRevision(n => n + 1);
    setError("");
    setBusy(false);
  }, [operation]);

  useEffect(() => {
    // Drop imported state before a possible back/forward cache snapshot.
    const clear = () => flushSync(() => reset());
    window.addEventListener("pagehide", clear);
    return () => {
      operation.cancel();
      window.removeEventListener("pagehide", clear);
    };
  }, [operation, reset]);

  function open(file: File, compare = false) {
    if (!compare) reset();
    else setSecond(null);
    void operation.run(signal => openInspectionFile(file, signal), {
      onStart: () => { setBusy(true); setError(""); },
      onSuccess: opened => {
        if (compare) setSecond(opened);
        else setFirst(opened);
      },
      onError: () => setError("Could not open " + (compare ? "the comparison" : "this file") +
        ". Choose a valid v3 report or local recording up to " + maxMiB + " MiB."),
      onSettled: () => setBusy(false)
    });
  }

  return <div className={s.desk}>
    <div className={s.start}>
      <header className={s.intro}>
        <div className={s.kicker}>Local analysis</div>
        <h1>Investigate a visit</h1>
        <p>Follow requests, check cookie sources and compare visits using the example or a saved report.</p>
      </header>
      <section aria-label="Open reports" className={s.imports}>
        <div className={s.actions}>
          <FileButton title="Open report" busy={busy} onOpen={file => open(file)} />
          {first && <FileButton title="Compare another file" busy={busy} onOpen={file => open(file, true)} />}
          {example && first !== example && <button disabled={busy} type="button" onClick={() => reset(example)}>Use example</button>}
          {(first || busy || error) && <button type="button" onClick={() => reset()}>Clear all</button>}
        </div>
        <div className={s.muted}>v3 reports or local recordings up to {maxMiB} MiB. Files stay in this tab.
          You can disconnect after the page loads.</div>
        <details className={s.guide}>
          <summary>How to get a file</summary>
          <p>Download the JSON from a Site Behavior Lab v3 report. Opening a file here makes no visit or upload.
            Treat it as sensitive even after redaction.</p>
          <p>For script activity, use a trusted local checkout with Chromium installed. Run this command with a public
            page you have permission to test.</p>
          <code>node bin/sbl.mjs record https://example.org/ --output visit.json</code>
          <p>The command visits the page from your network and scrolls in a fresh browser context.
            Keep the recording private. Check the printed digest after opening it.</p>
        </details>
        <div role="status">{busy ? "Reading locally…" : ""}</div>
        {error && <p role="alert">{error}</p>}
        <noscript>Enable JavaScript to inspect a report in this browser.</noscript>
      </section>
    </div>
    {first && <VisitReviewBoundary key={revision}>
      <FileDetails file={first} kind={first === example ? "Published example" : first.activity ? "Local recording" : "Local report"} />
      {second && <>
        <FileDetails file={second} kind="Comparison file" />
        <button type="button" onClick={() => setSecond(null)}>Remove comparison</button>
        {Boolean(first.activity) !== Boolean(second.activity)
          ? <p className={s.notice}>Comparison withheld. Profiling can change page behavior. Choose two ordinary reports or two local recordings.</p>
          : <SavedComparison first={first.report} second={second.report} />}
      </>}
      <VisitSwitch report={first.report} selected={visit} choose={setVisit} />
      <VisitInspector key={visit} report={first.report} visit={visit} activity={first.activity} />
    </VisitReviewBoundary>}
  </div>;
}
