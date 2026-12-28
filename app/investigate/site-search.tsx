import { useEffect, useRef, useState, type FormEvent } from "react";
import { scanPrefillHref } from "@/lib/scan-prefill";
import { websiteOrigin } from "@/lib/v3/online/protocol";
import { cases, ledger } from "@/lib/v3/cases/questions";
import { archiveScope, federalCount, lookupIn, reviewIn, sourceUrl, type CaseRows, type Library, type Baseline as SearchResult } from "@/lib/v3/cases/edition";
import { publishedReportLink, publishedSummaryUrl } from "@/lib/v3/client-urls";
import { LIVE_SCAN_API_BASE, STATIC_EXPORT, LIVE_SCAN_ENABLED } from "../client-runtime";
import { FederalRegistration } from "@/app/_components/v3/DomainSource";
import { ReviewCards } from "./review-card";
import { NextStep } from "./next-step";
import s from "./investigate.module.css";
import c from "./case.module.css";

function openPlan(base: string, origin: string | null) {
  window.location.assign(base + "/investigate/live/" + (origin ? "#site=" + encodeURIComponent(origin) : ""));
}

/** Only search the in-memory public edition. Never send a keystroke or
 * navigate on an implicit submit. The separate plan requires authorization. */
export function SiteSearch({ base, onSearch, onLookup }: {
  base: string; onSearch: (active: boolean) => void; onLookup: (origin: string) => void;
}) {
  const [name, setName] = useState("");
  const [invalid, setInvalid] = useState(false);
  function change(value: string) {
    setName(value);
    onLookup("");
    setInvalid(false);
    onSearch(Boolean(value.trim()));
  }
  function search(value: string) {
    const origin = websiteOrigin(value);
    setInvalid(!origin);
    onLookup(origin ?? "");
  }
  function investigate() {
    const origin = websiteOrigin(name);
    if (name.trim() && !origin) { setInvalid(true); return; }
    openPlan(base, origin);
  }
  return <div className={s.siteSearch}>
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); search(name); }} autoComplete="off">
      <div className={c.searchLabel}>
        <label htmlFor="investigation-name">Find evidence for a website</label>
        {name && <button type="button" onClick={() => {
          change("");
          document.getElementById("investigation-name")?.focus();
        }}>Clear search</button>}
      </div>
      <div className={s.actions}>
        <input id="investigation-name" type="text" inputMode="url" autoCapitalize="off" autoComplete="off"
          spellCheck={false} maxLength={269} placeholder="cdc.gov" value={name}
          aria-invalid={invalid} aria-describedby={invalid ? "search-hint search-error" : "search-hint"} onChange={e => change(e.currentTarget.value)} />
        <button type="submit">Find evidence</button>
        {LIVE_SCAN_ENABLED && <button type="button" onClick={investigate}>Investigate online</button>}
      </div>
    </form>
    <div id="search-hint" className={s.muted}>Search stays in this tab. {LIVE_SCAN_ENABLED &&
      "Investigate online opens a plan for your approval."}</div>
    {invalid && <p id="search-error" role="alert">Enter a public domain only. Leave out paths, accounts and query strings.</p>}
    <div className={c.try}>Try {cases.map(item => <button key={item.slug} type="button"
      onClick={() => { change(item.domain); search(item.domain); }}>{item.domain}</button>)}</div>
  </div>;
}

function Baseline({ item, base }: { item: SearchResult; base: string }) {
  const link = publishedReportLink(item.id, { staticExport: STATIC_EXPORT, basePath: base, scanApiBase: LIVE_SCAN_API_BASE });
  const earlier = item.earlier;
  return <article>
    <h2>Public scan of {item.domain}</h2>
    <p className={s.muted}>Site Behavior Lab · {item.measured.slice(0, 10)} UTC · {item.scanner} · One desktop baseline</p>
    <p>{item.summary}</p>
    {item.analyticsNote && <p className={s.notice}>{item.analyticsNote}</p>}
    {item.coverageNote && <p className={s.notice}>{item.coverageNote}</p>}
    <p>The baseline left choices untouched. It cannot show what changes after a saved refusal.</p>
    <div className={c.baseline}>
      {item.questions.map(q => <details key={q.prompt.topic}>
        <summary>{q.prompt.question}</summary>
        <p>{q.answer}</p>
        {q.examples.length > 0 && <>
          <p className={s.muted}>{q.prompt.topic === "destinations" ?
            "Examples by catalog domain. A domain can serve different products and purposes." :
            q.prompt.topic === "storage" ? "Selected cookie name patterns. Names alone cannot establish the writer." :
            "Examples of recorded activity."}</p>
          <ul>{q.examples.map(row => <li key={row.pointer}>{row.fact} · <code>{row.pointer}</code></li>)}</ul>
        </>}
        <p className={s.muted}>{q.prompt.limit}</p>
        <p>Source rows · <code>{q.evidence.join(", ")}</code></p>
      </details>)}
      {item.comparisons.map((v, i) => <details key={i}>
        <summary>What changed with {v.condition === "GPC" ? "Global Privacy Control" : v.condition.toLowerCase()}?</summary>
        <p>{v.answer}</p><p className={s.muted}>{v.signal}</p>
        <p>One visit per condition. Differences may reflect timing. Only same-site analytics patterns are compared here.</p>
        <p>Source rows · <code>{v.evidence.join(", ")}</code></p>
      </details>)}
      {earlier && <details>
        <summary>Has the site changed since the last recording?</summary>
        <p>{earlier.comparable ? "The two records have comparable conditions. A single pair cannot establish a trend." :
          "A change in site behavior cannot be inferred from this pair."} {earlier.reason}</p>
        <p><a href={sourceUrl(earlier)} rel="noreferrer">Earlier source · {earlier.measured.slice(0, 10)}</a> · {earlier.scanner}</p>
        <p>File SHA-256 · <code>{earlier.sha256}</code></p>
      </details>}
      <details>
        <summary>Check the source and corrections</summary>
        <p><a href={sourceUrl(item)} rel="noreferrer">{item.revision ? "Source at the recorded revision" : "Source for this report ID"}</a> · File SHA-256 <code>{item.sha256}</code></p>
        <p>{item.events.length ? item.events.join(", ") : "No correction recorded in this edition."} <a href={ledger} rel="noreferrer">Check for updates</a>.</p>
      </details>
    </div>
    <div className={c.links}><a href={link.href}>{link.jsonOnly ? "Open source JSON" : "View this scan"}</a>
      <a href={publishedSummaryUrl(item.id, base)}>Read the evidence summary</a></div>
  </article>;
}

export function PublicLookup({ origin, base, rows, edition }: { origin: string; base: string; rows: CaseRows; edition: Library }) {
  const domain = new URL(origin).hostname;
  const { report, review, federal, registration, archive, activities } = lookupIn(edition, domain);
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const result = summary.current;
    if (!result) return;
    result.focus({ preventScroll: true });
    result.scrollIntoView({ block: "start" });
  }, [domain]);
  const quick = scanPrefillHref(origin);
  const plan = LIVE_SCAN_ENABLED && <div className={c.links}>
    <button type="button" onClick={() => openPlan(base, origin)}>Review a new investigation</button>
    {quick && <button type="button" onClick={() => window.location.assign(base + quick)}>Review a new scan</button>}
    <span className={s.muted}>Run only with permission. Reviewing a plan makes no visits to the target.</span>
  </div>;
  return <div className={c.lookup}>
    <div className={c.resultHeader} tabIndex={-1} ref={summary}>
      <p role="status">Results for <strong><bdi>{domain}</bdi></strong> · {review && report ? "Reviewed questions and a public scan" :
        review ? "Reviewed questions from an earlier study" : report ? "Public scan" :
        archive ? `${archive.count} archived ${archive.count === 1 ? "visit" : "visits"} · Latest ${archive.date.slice(0, 10)} UTC. No current baseline.` :
        activities.length ? "Related studies or statements. No current baseline." : "No matching public scan in this snapshot."}</p>
    </div>
    {!!activities.length && <div className={c.directory}>
      <strong>What happens during an activity?</strong>
      {activities.map(a => <p key={a.id}>
        <a href={base + "/investigate/actions/#" + a.id}>{a.title}</a>
        {" · "}{a.coverage === "context" ? "Operator statement" : a.coverage === "untested" ? "Choice untested" :
          a.coverage === "partial" ? "Partial test" : "Measured"}
        {a.measured ? " · " + a.measured.slice(0, 10) : a.published ? " · Published " + a.published : " · Undated"}
      </p>)}
      <p className={s.muted}>Check the tested action, publisher and date. A homepage visit may cover only the first step.</p>
    </div>}
    {review && <ReviewCards item={review} {...reviewIn(edition, review)} base={base} agency={federal?.agency} rows={rows[review.slug]} />}
    {report && <Baseline item={report} base={base} />}
    {archive && <div className={c.directory}>
      <strong>Historical evidence · {archive.domain}</strong>
      <p><a href={base + archive.path + "/"}>Browse {archive.count} archived {archive.count === 1 ? "visit" : "visits"}</a> · Latest {archive.date.slice(0, 10)} UTC.</p>
      <p className={s.muted}>{archiveScope} These visits used earlier methods and may cover a different page. Check each address, date and coverage before drawing conclusions about current behavior.</p>
    </div>}
    {federal && <div className={c.directory}>
      <strong>GSA directory · {federal.agency}</strong>
      <p>GSA lists {federal.root}. This is a lead for finding the agency. It provides no permission to test or evidence about privacy practices.</p>
      <details><summary>Where the listing came from</summary>
        <p><a href={federal.source} rel="noreferrer">GSA primary dataset</a> · measured {federal.scanned.slice(0, 10)} · downloaded {federal.retrieved}.</p>
        <p>Source CSV SHA-256 · <code>{federal.sha256}</code></p>
      </details>
    </div>}
    {registration && <div className={c.directory}><FederalRegistration record={registration} /></div>}
    {!report && <article>
      <h2>What you can still check</h2>
      <p>We have {edition.publications.length} current baselines, an older archive covering {edition.history.length} sites and a directory of {federalCount} federal homepages.
        Missing coverage tells us nothing about this website’s practices.</p>
      <ol>
        <li>Read the privacy and cookie notices. Follow links to service providers and definitions. Record the wording, date and pages it covers.</li>
        <li>Identify the action in the promise. Loading a script, sending a field, storing a cookie and retaining data need different evidence.</li>
        <li>Ask for the applicable settings and data categories. Keep private histories, credentials and personal records out of the request.</li>
      </ol>
    </article>}
    {!review && <NextStep lead={{ domain, agency: federal?.agency, date: report?.measured.slice(0, 10),
      observation: report?.summary ?? (archive ? "There is a separate historical archive for this domain." : undefined), evidence: report && sourceUrl(report),
      question: "Which optional services load before a choice, and how does a saved refusal change what they receive on the next page?" }} />}
    <div className={c.links}>
      <button type="button" onClick={() => document.getElementById("investigation-name")?.focus()}>Back to search</button>
    </div>
    {plan}
  </div>;
}
