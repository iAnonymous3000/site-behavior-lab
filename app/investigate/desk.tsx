"use client";

import { useCallback, useEffect, useRef, useState, type Ref } from "react";
import { flushSync } from "react-dom";
import { LIVE_SCAN_ENABLED } from "@/app/client-runtime";
import { LatestClientOperation } from "@/lib/client-fetch-policy";
import { BROWSER_V3_SCAN_RESPONSE_MAX_BYTES } from "@/lib/report-resource-limits";
import { label, openInspectionFile, openInvestigation, type InspectionFile, type JourneyFile } from "@/lib/v3/inspect";
import type { Bundle } from "@/lib/v3/online/evidence";
import { digestInput, incompleteDigest } from "@/lib/v3/cases/digest-input";
import { evidenceFileMessage } from "@/lib/v3/cases/file-feedback";
import { CASE_LIMIT, openCase, readPrivateFile, type Casebook, type Original } from "@/lib/v3/cases/casebook";
import { CasePanel, StartCase } from "./private-case";
import { OnlineReport } from "./online-report";
import { useLeaveWarning } from "./use-leave-warning";
import type { CaseRows, Library } from "@/lib/v3/cases/edition";
import { unpackPageReportV3, type PageReportV3 } from "@/lib/v3/report-page-props";
import { PublicLookup, SiteSearch } from "./site-search";
import { JourneyReview, PlanBuilder } from "./journey";
import { VisitInspector, VisitReviewBoundary, VisitSwitch, SavedComparison } from "./inspector";
import { BrowserControls } from "./browser-controls";
import { InvestigationGuide } from "../_components/investigation-guide";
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
    <button type="button" aria-disabled={busy} onClick={() => { if (!busy) picker.current?.click(); }}>{title}</button>
  </>;
}

function FileDetails({ file, kind, heading }: {
  file: InspectionFile | JourneyFile; kind: string; heading?: Ref<HTMLHeadingElement>
}) {
  const [expected, setExpected] = useState("");
  const date = new Date("journey" in file ? file.journey.startedAt : file.report.scannedAt);
  const recorded = Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 19).replace("T", " ") + " UTC" : "Time unknown";
  const check = digestInput(expected);
  return <div className={s.file}>
    <div>
      <div className={s.kicker}>{kind}</div>
      <h2 tabIndex={-1} ref={heading} dir="ltr">{label("journey" in file ? file.journey.site : file.report.canonicalDomain)}</h2>
      <div className={s.muted}>{recorded} · {"journey" in file ? "Chromium " + file.journey.chromium : label(file.report.provenance.scannerVersion)}</div>
      {"report" in file && <div className="print-only">Report ID · {file.report.reportId}</div>}
    </div>
    <details>
      <summary>Check SHA-256</summary>
      <code>{file.sha256}</code>
      <label>Expected digest from a trusted source
        <input type="text" value={expected} placeholder="64 hexadecimal characters" spellCheck={false}
          autoComplete="off" autoCapitalize="off" onChange={e => setExpected(e.currentTarget.value)} />
      </label>
      <div role="status">{check === null ? incompleteDigest : !check ? ""
        : check === file.sha256 ? "Digest matches." : "Digest mismatch. Check the original file."}</div>
      <div className={s.muted}>This checks the original bytes. It cannot verify who made the report or what happened.</div>
    </details>
  </div>;
}

export function InspectionDesk({ example: packed, base = "", rows, edition }: {
  example: { report: PageReportV3; sha256: string } | null; base?: string; rows: CaseRows; edition: Library;
}) {
  const [example] = useState<InspectionFile | null>(() => packed && {
    sha256: packed.sha256, report: unpackPageReportV3(packed.report)
  });
  const [operation] = useState(() => new LatestClientOperation());
  const [first, setFirst] = useState<InspectionFile | null>(example);
  const [online, setOnline] = useState<{ bundle: Bundle; raw: string } | null>(null);
  const [book, setBook] = useState<{ value: Casebook; fresh: boolean } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [selected, setSelected] = useState<Original | null>(null);
  const reading = useRef<HTMLDivElement>(null);
  const [study, setStudy] = useState<JourneyFile | null>(null);
  const [second, setSecond] = useState<InspectionFile | null>(null);
  const [searching, setSearching] = useState(false);
  const [lookupOrigin, setLookupOrigin] = useState("");
  const [revision, setRevision] = useState(0);
  const [visit, setVisit] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const fileTitle = useRef<HTMLHeadingElement>(null);

  // Replace displayed evidence only after the active reader has accepted
  // its successor. A failed, cancelled or superseded read commits nothing.
  const replace = useCallback((file: InspectionFile | null = null) => {
    setStatus("");
    setSearching(false);
    setLookupOrigin("");
    setStudy(null);
    setOnline(null);
    setBook(null);
    setDirty(false);
    setSelected(null);
    setFirst(file);
    setSecond(null);
    setVisit(0);
    setRevision(n => n + 1);
    setError("");
    setBusy(false);
  }, []);

  const reset = useCallback((file: InspectionFile | null = null, focusTitle = true) => {
    operation.cancel();
    replace(file);
    if (focusTitle) title.current?.focus();
  }, [operation, replace]);

  useEffect(() => {
    // Drop imported state before a possible back/forward cache snapshot.
    const clear = () => flushSync(() => reset(null, false));
    window.addEventListener("pagehide", clear);
    return () => {
      operation.cancel();
      window.removeEventListener("pagehide", clear);
    };
  }, [operation, reset]);

  useLeaveWarning(dirty);

  function clearAll() {
    if (!dirty || window.confirm("Discard the unsaved case changes and clear this tab?")) reset();
  }
  function restore(file: File) {
    void operation.run(async signal => openCase(await readPrivateFile(file, signal, CASE_LIMIT), signal), {
      onStart: () => { setBusy(true); setError(""); },
      onSuccess: value => {
        replace();
        setBook({ value, fresh: false });
        setStatus("Opened private case.");
      },
      onError: issue => setError(evidenceFileMessage(issue,
        "Could not verify the case. Check the original studies, history and case format.")),
      onSettled: () => setBusy(false)
    });
  }

  function open(file: File, compare = false) {
    void operation.run(signal => compare ? openInspectionFile(file, signal) : openInvestigation(file, signal), {
      onStart: () => { setBusy(true); setError(""); },
      onSuccess: opened => {
        if (!compare) replace();
        if ("online" in opened) {
          setOnline({ bundle: opened.online, raw: opened.original });
          setStatus("Opened investigation for " + new URL(opened.online.evidence.origin).hostname + ".");
        } else if ("journey" in opened) {
          setStudy(opened);
          setStatus("Opened journey for " + label(opened.journey.site) + ".");
        } else {
          if (compare) setSecond(opened);
          else setFirst(opened);
          setStatus((compare ? "Opened comparison for " : "Opened report for ") + label(opened.report.canonicalDomain) + ".");
        }
      },
      onError: issue => setError(evidenceFileMessage(issue,
        "Could not open " + (compare ? "the comparison" : "this file") +
        ". Choose a valid v3 report or local recording up to " + maxMiB + " MiB." +
        (compare ? " Compare journeys within their own file." : " Journeys and online evidence must be intact and at most 8 MiB."))),
      onSettled: () => setBusy(false)
    });
  }

  const saved = study || online || book || second || (first && first !== example);
  return <div className={s.desk}>
    <BrowserControls base={base} label="Website search and file tools">
    <div className={s.start}>
      <header className={s.intro}>
        <div className={s.kicker}>Site Behavior Lab · Investigations</div>
        <h1 tabIndex={-1} ref={title}>{book ? "Review a private case" : saved ? "Inspect a saved visit" : "Investigate a website"}</h1>
        <p>{saved ? "Files stay in this tab. Save your work before clearing it or leaving the page." : LIVE_SCAN_ENABLED
          ? "See what a site sent, what its privacy notice says and what changed after a refusal. Search existing evidence or review a new test."
          : "Look up a published scan or inspect a saved report in this tab."}</p>
        {!saved && !searching && LIVE_SCAN_ENABLED && <InvestigationGuide here="/investigate/" />}
        {!study && !online && !book && (!first || first === example) && !second &&
          <SiteSearch key={revision} base={base} onLookup={setLookupOrigin} onSearch={setSearching} />}
        {!study && !online && !book && (!first || first === example) && !busy && !second && !searching && <div className={s.links}>
          <a href={base + "/investigate/mozilla/"}>Read the Mozilla investigation</a>
          <a href={base + "/investigate/verify/"}>Check a finding yourself</a>
          <a href={base + "/"}>Scan a public page</a>
        </div>}
      </header>
      <section aria-label="Open reports" className={s.imports}>
        {!saved && <h2 className={s.kicker}>Review a file privately</h2>}
        <div className={s.actions}>
          {(!book && !online) && <>
            <FileButton title="Open report" busy={busy} onOpen={file => open(file)} />
            <FileButton title="Open private case" busy={busy} onOpen={restore} />
          </>}
          {first && (first !== example || second) && !searching && <FileButton title="Compare another file" busy={busy} onOpen={file => open(file, true)} />}
          {example && !book && !online && first !== example && <button disabled={busy} type="button" onClick={() => reset(example)}>Use example</button>}
          {(saved || busy || error) && <button type="button" onClick={clearAll}>Clear all</button>}
        </div>
        {!online && !book && <>
        <div className={s.muted}>v3 reports and recordings up to {maxMiB} MiB. Journeys and online evidence up to 8 MiB. Files stay in this tab.
          Private cases up to {CASE_LIMIT / 1024 ** 2} MiB. You can disconnect after the page loads.</div>
        <details className={s.guide}>
          <summary>How to get a file</summary>
          {!saved && !searching && !busy && <p>To practice without visiting a target site,{" "}
            <a href={base + "/methodology/#policy-examples"}>download two synthetic policy studies</a>.</p>}
          <p>Save the evidence JSON after an online investigation or download a v3 report. Opening a file here makes no visit or upload.
            Treat it as sensitive even after redaction.</p>
          <p>For script activity, use a trusted local checkout with Chromium installed. Run this command with a public
            page you have permission to test.</p>
          <code>node bin/sbl.mjs record https://example.org/ --output visit.json</code>
          <p>The command visits the page from your network and scrolls in a fresh browser context.
            Keep the recording private. Check the printed digest after opening it.</p>
        </details>
        <PlanBuilder key={revision} />
        </>}
        <div role="status">{busy ? "Reading locally…" : error ? "" : status}</div>
        {error && <p role="alert">{error}
          {(second || study || first || lookupOrigin) && " The previous evidence is still displayed."}
        </p>}
      </section>
    </div>
    {(first || study || book) && <p className="print-only">
      Printed selection · Other visits, tabs, results and private notes may be omitted. Keep the original evidence files.
      {error && " A file failed to open. This is the previous evidence."}
    </p>}
    {lookupOrigin && <PublicLookup edition={edition} key={lookupOrigin} origin={lookupOrigin} base={base} rows={rows} />}
    {book && <VisitReviewBoundary key={revision}>
      <CasePanel initial={book.value} fresh={book.fresh} onDirty={setDirty} show={value => {
        setSelected(value);
        if (value) requestAnimationFrame(() => reading.current?.focus());
      }} />
      {selected && <div ref={reading} tabIndex={-1}>
        <OnlineReport key={selected.sha256} bundle={selected.bundle} original={selected.raw} imported />
      </div>}
    </VisitReviewBoundary>}
    {online && <VisitReviewBoundary key={revision}>
      <OnlineReport bundle={online.bundle} original={online.raw} imported>
        <StartCase key={online.bundle.sha256} raw={online.raw} onStart={value => {
          setSelected(value.studies[0]);
          setBook({ value, fresh: true });
          setOnline(null);
          setDirty(true);
        }} />
      </OnlineReport>
    </VisitReviewBoundary>}
    {study && <VisitReviewBoundary key={revision}>
      <FileDetails file={study} kind="Local journey" />
      <JourneyReview file={study.journey} digest={study.sha256} />
    </VisitReviewBoundary>}
    {first && !searching && <VisitReviewBoundary key={revision}>
      <FileDetails heading={fileTitle} file={first} kind={first === example ? "Published example" : first.activity ? "Local recording" : "Local report"} />
      {first === example && !second && <div className={s.actions}>
        <FileButton title="Compare example with a file" busy={busy} onOpen={file => open(file, true)} />
        <button type="button" onClick={() => reset()}>Close example</button>
      </div>}
      {second && <>
        <FileDetails key={second.sha256} file={second} kind="Comparison file" />
        <button type="button" disabled={busy} onClick={() => {
          setSecond(null);
          setStatus("Comparison removed.");
          setError("");
          fileTitle.current?.focus();
        }}>Remove comparison</button>
        {Boolean(first.activity) !== Boolean(second.activity)
          ? <p className={s.notice}>Comparison withheld. Profiling can change page behavior. Choose two ordinary reports or two local recordings.</p>
          : <SavedComparison first={first.report} second={second.report} />}
      </>}
      <VisitSwitch report={first.report} selected={visit} choose={setVisit} />
      <VisitInspector key={visit} report={first.report} visit={visit} activity={first.activity} digest={first.sha256} />
    </VisitReviewBoundary>}
    </BrowserControls>
  </div>;
}
