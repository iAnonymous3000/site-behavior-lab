"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { plural } from "@/lib/text-format";
import { CHANNEL, CONDITION, differenceText, journeyFindings, journeyMarkdown, METRIC, metricKeys, PROMISES, resultText } from "@/lib/v3/journey/findings";
import { passivePlan } from "@/lib/v3/journey/plan";
import type { Journey, JourneyRequest, Observation, Snapshot } from "@/lib/v3/journey/evidence";
import { downloadJson, downloadText } from "./downloads";
import s from "./investigate.module.css";

export function PlanBuilder() {
  const [pages,setPages] = useState("");
  const [error,setError] = useState("");
  function save() {
    try {
      const urls = pages.trim().split(/\s+/).map(item => item.startsWith("https://") ? item : "https://" + item);
      const plan = passivePlan(urls);
      downloadJson(plan, "journey-plan.json");
      setError("");
    } catch {
      setError("Enter one to six different HTTPS pages on the same origin. Use full, plain paths without credentials, queries or fragments.");
    }
  }
  return <details className={s.guide}>
    <summary>Plan a private, multi-page test</summary>
    <p>Use public pages you may test. This creates a local file. No site is contacted here.
      Only include paths you can safely save. Check the final address of each page first.</p>
    <label>HTTPS pages, one per line
      <textarea value={pages} onChange={e => setPages(e.currentTarget.value)} spellCheck={false} autoComplete="off"
        rows={3} maxLength={4200} placeholder={"https://example.org/\nhttps://example.org/about/"} />
    </label>
    <button onClick={save} type="button">Save test plan</button>
    <div role="status">{error}</div>
    <p>From your local checkout with Chromium installed, run the command below. Each page gets six visits from your network.
      The test compares defaults, Global Privacy Control (GPC) and Do Not Track (DNT) in separate profiles.
      It makes no privacy choices.</p>
    <code>node bin/sbl.mjs journey --plan journey-plan.json --output results.json</code>
    <p>Keep both files outside your checkout. Adjust the paths, then open results.json here.
      For consent tests, see docs/experiments in the project.</p>
  </details>;
}

const yes = (v: boolean | null) => v === null ? "Unknown" : v ? "Yes" : "No";
const permission = (v: boolean | null) => v === null ? "Unknown" : v ? "Granted" : "Denied";
const time = (t: number | null) => t === null ? "time unknown" : (t/1000).toFixed(3) + " s";
const alias = (n: number | null) => n ? "ID " + n : "No comparable ID";
const cookieLabel = {ga:"_ga",consent:"Choice",stripeMid:"__stripe_mid",stripeSid:"__stripe_sid",optOut:"Opt-out"};
function lifetime(seconds:number) {
  if (seconds >= 86400) return "about " + Math.round(seconds/86400) + " d";
  if (seconds >= 60) return "about " + Math.round(seconds/60) + " min";
  return seconds + " s";
}
const pageName = (v: Pick<Observation,"role"|"page">, names: string[]) => v.role === "page" ? names[v.page-1] ?? "Page " + v.page :
  ({prior:"Before choices · " + (names[v.page-1] ?? "Page " + v.page), settings:"Settings", reopened:"Reopened settings","opt-out":"Telemetry opt-out","opt-out-reopened":"Reopened opt-out"})[v.role];

function SnapshotView({ state, when }: { state:Snapshot | null; when:string }) {
  const v = state;
  return <article className={s.card}>
    <h4>{when}</h4>
    {v ? <>
      <p>Analytics cookie (_ga) · {v.gaPresent ? alias(v.ga) : "None seen"}<br />
        GA property cookie (_ga_*) · {yes(v.session)}<br />Conversion linker key (_gcl_ls) · {yes(v.gcl)}</p>
      <p>Analytics selected · {yes(v.analyticsSelected)}<br />Preference selected · {yes(v.preferenceSelected)}<br />
        Saved analytics allowed · {yes(v.analytics)}<br />Saved preference allowed · {yes(v.preference)}<br />
        Telemetry opt-out · {yes(v.optOut)}</p>
      <p><strong>Recorded tag commands</strong><br />Analytics storage · {permission(v.mode.analytics)}<br />
        Ad storage · {permission(v.mode.ads)}<br />Ad user data · {permission(v.mode.adData)}<br />
        Ad personalization · {permission(v.mode.personalization)}</p>
      <p>Stripe cookies · mid {yes(v.stripeMid)} · sid {yes(v.stripeSid)} · m {yes(v.stripeDomainCookie)}</p>
      <p className={s.muted}>Remaining browser lifetime · {Object.entries(v.ttl)
        .flatMap(([k,n]) => n===null ? [] : [cookieLabel[k as keyof typeof cookieLabel] + " " + lifetime(n)])
        .join(" · ") || "Unknown"}</p>
    </> : <p>No sample available.</p>}
  </article>;
}

function Request({ row, o, highlight }: { row:JourneyRequest; o:Observation; highlight:boolean }) {
  const w = row.wire;
  const since = o.confirmed !== null && row.started >= o.confirmed ? row.started - o.confirmed : null;
  return <article className={s.traceRow} data-match={highlight || undefined}>
    <div className={s.kicker}>#{row.position} · {time(row.started)} · {row.owner}
      {since === 0 ? " · same millisecond as confirmation, order unknown" :
        since !== null && " · " + time(since) + " after confirmation"}</div>
    <h5>{CHANNEL[row.kind]} · <bdi>{row.destination}</bdi> · {row.method} {row.status ?? "status unknown"}</h5>
    <p>{row.sameSite ? "Same site" : "Third party"} · {row.delivery === "blocked-csp" ? "Blocked by page policy" : row.delivery} · response observed {time(row.responded)}
      {!row.complete && " · decoding incomplete"}</p>
    {row.events.length > 0 && <p>Events · {row.events.join(", ")}
      {row.depths.length > 0 && " · " + row.depths.join("%, ") + "%"}
      {row.firstField && " · first field " + row.firstField}</p>}
    {row.kind === "ga4" && <p>Event client · {alias(row.client)} · storage code {row.gcs ?? "unknown"} · npa {row.npa === null ? "unknown" : Number(row.npa)}</p>}
    {w ? <p>Request headers · analytics cookie {w.gaPresent ? alias(w.ga) : row.owner === "page" ? "not seen" : "not seen in the available headers"}
      {" · "}refusal {yes(w.refused)} · GPC {yes(w.gpc)} · DNT {yes(w.dnt)}
      {w.stripeMid && " · __stripe_mid present"}{w.stripeSid && " · __stripe_sid present"}</p>
      : <p>Request headers unavailable or ambiguous.</p>}
    {row.fields.length > 0 && <p>Fields · {row.fields.join(", ")}</p>}
    {(row.queryMarker || row.fragmentMarker) && <p>Page location carried
      {row.queryMarker && " the query marker"}{row.fragmentMarker && " the fragment marker"}.</p>}
  </article>;
}

export function WindowDetails({ visit:o, matches, path, inventory }: { visit:Observation; matches:string[]; path:string; inventory?: string }) {
  return <>
    <p><code>{path}</code> · HTTP {o.status ?? "unknown"} · region reported by page {o.region ?? "unknown"}
      {" · "}{inventory ?? plural(o.requestsSeen, "request") + " seen"} · {plural(o.requests.length, "retained row")}</p>
    {o.gaps.length > 0 && <p className={s.notice}>Incomplete evidence · {o.gaps.join(", ")}</p>}
    <p>Page GPC · {yes(o.gpc)} · Page DNT · {yes(o.dnt)} · Reported consent required · {yes(o.needsConsent)}
      {" · "}Recognized banner visible · {yes(o.bannerVisible)}</p>
    {o.promises.map(q => <p className={s.notice} key={q.index}>Statement {q.index + 1} · {q.visible ? "Visible text" :
      q.found ? "In document text" : q.found === false ? "No exact text match" : "Unknown"}. {PROMISES[q.kind]}</p>)}
    <dl className={s.moments}>
      {([["Choice",o.choice],["Save",o.save],["Confirmation",o.confirmed],["Scroll",o.scroll],["End",o.duration]] as const)
        .map(([k,t]) => <div key={k}><dt>{k}</dt><dd>{time(t)}</dd></div>)}
    </dl>
    <p className={s.muted}>Elapsed times start at the browser observation boundary. The choice and save times mark the start of the actions.
      {" "}Bottom reached · {yes(o.bottom)}. IDs can only be compared within this profile.</p>
    <div className={s.samples}>
      <SnapshotView state={o.before} when="After load, before action" />
      <SnapshotView state={o.after} when="After scrolling" />
    </div>
    {!!o.paymentLinks && <p>Payment links · {o.paymentLinks} · containing flow parameters {o.taggedLinks ?? "unknown"}
      {" · "}matching all three response fields {o.matchedLinks ?? "unknown"}
      {" · "}payment document request observed {yes(o.paymentOpened)}</p>}
    <h4>Selected requests in order</h4>
    <p className={s.muted}>These rows cover document requests and supported channels. Worker activity can continue in the background.
      Highlighted rows support the selected question.</p>
    {o.requests.map((r,j) => <Request key={r.position} row={r} o={o} highlight={matches.includes(path + "/requests/" + j)} />)}
  </>;
}

export function JourneyReview({file,names=[],digest,initial}:{file:Journey;names?:string[];digest?:string;initial?:string}) {
  const info=useMemo(() => journeyFindings(file),[file]);
  const start=Math.max(0,info.records.findIndex(r=>r.path===initial));
  const [selection,setSelection]=useState({index:start, rows:[] as string[]});
  const [page,setPage] = useState(info.records[start].page || 1);
  const [metric,setMetric] = useState<{variant:string;key:string} | null>(null);
  const focus=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    if(initial) {
      focus.current?.focus();
      focus.current?.scrollIntoView({block:"start"});
    }
  },[initial]);
  const current=info.records[selection.index];
  const comparisons=info.controls.filter(r=>r.page===page);
  const channels=metricKeys.filter(k => k === "analytics" || k === "pageView" ||
    info.controls.some(r => r.cells.some(c => c.key === k && (c.yes || c.records.some(e=>e.rows.length)))));
  const measuring=comparisons.find(r=>r.variant===metric?.variant)?.cells.find(c=>c.key===metric?.key);
  const related=info.records.filter(r=>r.profile === current.profile && r.path!==current.path &&
    selection.rows.some(path=>path===r.path || path.startsWith(r.path+"/")));
  const visit=file.profiles[current.profile-1].visits.find(o => current.role === o.role && current.page === o.page)!;
  const go = (path:string,rows:string[]) => {
    const index=info.records.findIndex(r => r.path === path);
    if(index === -1) return;
    setSelection({index,rows});
    focus.current?.focus();
    focus.current?.scrollIntoView({block:"start"});
  };
  return <section className={s.panel} aria-label="Journey findings">
    <div className={s.findings}>
      <div className={s.kicker}>{plural(info.plannedVisits, "planned visit")} · {plural(info.profiles, "profile")} · {plural(info.withGaps, "visit")} with gaps</div>
      <h3 className={s.studyTitle}>{info.headline}</h3>
      <p>{info.limits[2]}</p>
      <details><summary>Coverage and exports</summary>
        <p>Desktop Chromium {file.chromium} · {file.startedAt} · normalized plan SHA-256 <code>{file.planSha256}</code></p>
        <ul>{info.limits.map(limit=><li key={limit}>{limit}</li>)}</ul>
        <p>Exports omit addresses and identifier aliases. Counts and file digests can still identify a case. Keep the source private.</p>
        <div className={s.actions}>
          <button type="button" onClick={()=>downloadJson({sourceSha256:digest,...info},"journey-findings.json")}>Export findings JSON</button>
          <button type="button" onClick={()=>downloadText(journeyMarkdown(info)+(digest ? "\n\nSource SHA-256 "+digest+"\n" : ""),
            "journey-report.md","text/markdown;charset=utf-8")}>Export Markdown</button>
        </div>
      </details>
    </div>
    {info.checks.length > 0 && <>
      <h3>Questions and evidence</h3>
      <p>Each fraction counts profiles with the observation among those we could evaluate.
        Open a question to see its limits and inspect each trial.</p>
      {info.checks.map(c => <details className={s.question} key={c.key}>
        <summary>{c.question} <strong>{resultText(c)}</strong></summary>
        <p>{c.yes ? c.meaning : c.tested ? "No qualifying observation in the evaluated profiles." : "The evidence could not answer this."}</p>
        <p className={s.muted}>{c.limit}</p>
        <div className={s.actions}>{c.records.map(r=>{
          const v = info.records.find(item => item.path === r.path)!;
          return <button key={r.path} type="button" onClick={()=>go(r.path,r.rows)}>Profile {v.profile} · {r.result === null ? "Unknown" : r.result ? "Observed" : "Not observed"} →</button>;
        })}</div>
      </details>)}
    </>}
    <h3>What changed across conditions?</h3>
    <div className={s.choices} aria-label="Page comparisons" role="group">
      {Array.from({length:file.pageCount},(_,i)=>
        <button type="button" aria-pressed={page===i+1} key={i} onClick={()=>{setPage(i+1);setMetric(null);}}>{names[i] ?? "Page "+(i+1)}</button>)}
    </div>
    <p>Visits with a matching 2xx response out of eligible visits. Settings and prior visits are separate.
      Select a count to inspect the evidence. A zero covers only this observation window.</p>
    <div className={s.controlGrid} tabIndex={0} role="region" aria-label="Scroll through channel results">
      <table>
        <thead><tr><th scope="col">Condition</th>{channels.map(m=><th key={m} scope="col">{METRIC[m]}</th>)}</tr></thead>
        <tbody>{comparisons.map(r=><tr key={r.variant}>
          <th scope="row">{CONDITION[r.variant]}</th>
          {r.cells.filter(c=>channels.includes(c.key)).map(cell=><td key={cell.key}>
            <button type="button" aria-pressed={metric?.variant===r.variant && metric?.key===cell.key}
              aria-label={resultText(cell) + " · " + CONDITION[r.variant] + " · " + METRIC[cell.key]}
              onClick={()=>setMetric({variant:r.variant,key:cell.key})}>{resultText(cell)}
            </button>
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {measuring && <div className={s.actions} role="group" aria-label="Inspect contributing visits">
      <strong>{METRIC[measuring.key]}</strong>
      {measuring.records.map(r => {
        const v = info.records.find(item => item.path===r.path)!;
        return <button type="button" key={r.path} onClick={()=>go(r.path,r.rows)}>
          Profile {v.profile} · {CONDITION[v.variant]} · {r.result === null ? "Unknown" : r.result ? "Observed" : "Not observed"} →
        </button>;
      })}
    </div>}
    {info.differences.some(r=>r.page===page) && <details className={s.question}>
      <summary>Differences from the default</summary>
      <p>These are differences in counts. They cannot establish what caused them.</p>
      <ul>{info.differences.filter(r=>r.page===page).map(r=><li key={r.variant+r.channel}>{differenceText(r)}</li>)}</ul>
    </details>}
    {info.split.filter(row=>row.page===page).map(row=><p key={row.variant+row.channel}>
      {CONDITION[row.variant]} · {METRIC[row.channel]} appeared in {row.yes}/{row.tested} evaluated visits despite no observed GA4 page view.
    </p>)}
    <p className={s.muted}>{info.limits[3]}</p>
    <h3 tabIndex={-1} ref={focus}>Inspect a visit</h3>
    <label>Profile and page
      <select value={selection.index} onChange={e=>setSelection({index:Number(e.currentTarget.value),rows:[]})}>
        {info.records.map((r,i)=><option key={r.path} value={i}>Profile {r.profile} · {CONDITION[r.variant]} · {pageName(r,names)}{r.gaps.length ? " · incomplete" : ""}</option>)}
      </select>
    </label>
    {!!related.length && <div className={s.actions}>Related evidence
      {related.map(r=><button type="button" key={r.path} onClick={()=>go(r.path,selection.rows)}>
        {pageName(r,names)} · Profile {r.profile} →
      </button>)}
    </div>}
    <div key={selection.index}>
      <WindowDetails visit={visit} path={current.path} matches={selection.rows} />
    </div>
  </section>;
}
