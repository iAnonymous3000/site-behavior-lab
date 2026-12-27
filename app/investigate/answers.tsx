"use client";

import { useMemo, useState } from "react";
import type { ScopeReview } from "@/lib/v3/online/claim-check";
import type { Analysis } from "@/lib/v3/online/analysis";
import { alternative, investigationBrief, traces, type Trace } from "@/lib/v3/online/brief";
import type { Bundle } from "@/lib/v3/online/evidence";
import type { Reference, Sample } from "@/lib/v3/online/observations";
import { readbackMatches } from "@/lib/v3/online/consent";
import { ROUTE } from "@/lib/v3/online/flow-findings";
import { siteLabel } from "@/lib/v3/online/attribution";
import c from "./online.module.css";
import s from "./investigate.module.css";

type Props = { report: Analysis; show: (r: Reference, trigger: HTMLButtonElement) => void };

function Sources({ paths, report, show }: Props & { paths: string[] }) {
  const visits = report.all.filter(({ visit, path }) => visit &&
    paths.some(p => p === path || p.startsWith(path + "/")));
  const indices = new Set(paths);
  const parameters = (sample: Sample) => sample.path + "/detail/review/parameters";
  function rows(sample: Sample) {
    return {
      sample, matches: sample.visit!.observed.requests.filter((_, i) => indices.has(sample.path + "/observed/requests/" + i)),
      parameters: indices.has(parameters(sample)) ? sample.visit!.detail?.review?.parameters?.rows.filter((_, i) =>
        indices.has(parameters(sample) + "/rows/" + i)) : undefined,
      flows: sample.visit!.detail?.review?.flows.filter((_, i) => indices.has(sample.path + "/detail/review/flows/" + i)),
      initiators: sample.visit!.detail?.initiators.filter((_, i) => indices.has(sample.path + "/detail/initiators/" + i))
    };
  }
  return <details className={c.citations}>
    <summary>Evidence references · {paths.length}</summary>
    {!!visits.length && <div className={c.refs}>{visits.map(sample =>
      <button key={sample.id} type="button" onClick={e => show(rows(sample), e.currentTarget)}>Open {sample.id}{
        paths[0]?.startsWith(parameters(sample) + "/rows/") && " · example"
      }</button>)}</div>}
    <p>Paths in the original evidence JSON</p>
    {paths.map(p => <code key={p}>{p}</code>)}
  </details>;
}

function Requests({ records, ...props }: Props & { records: Trace[] }) {
  const [site, setSite] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const destinations = [...new Set(records.map(t => t.destination))].sort();
  const saved = new Map(props.report.all.filter(({ step, mode, visit, usable }) =>
    usable && visit && (step.role === "page" || step.role === "reopened" || step.role === "opt-out-reopened") &&
    visit.readback && visit.readback === visit.beforeChoice &&
    readbackMatches(mode, visit.observed.before, visit.beforeChoice)
  ).map(sample => [sample.id, props.report.name(sample.mode)]));
  const items = records.filter(t => (!site || t.destination === site) &&
    (filter === "all" || (filter === "fields" && t.fields.length) || (filter === "callers" && t.chain.length) ||
      (filter === "after" && t.afterConfirmation) || (filter === "saved" && saved.has(t.visit)) ||
      (filter === "outside" && t.thirdParty) ||
      (filter === "background" && t.owner !== "page")));
  const size = 6;
  const start = page * size;
  return <details>
    <summary>Trace selected requests · {records.length}</summary>
    <p>Supported routes and analytics or ad requests only. Caller links use the browser stack and unique earlier script loads in one visit.
      Timing alone cannot establish a cause. A 2xx response cannot show what the recipient retained.</p>
    <div className={s.actions}>
      <label>Recipient
        <select className={c.selector} value={site} onChange={e => { setSite(e.currentTarget.value); setPage(0); }}>
          <option value="">All sites</option>
          {destinations.map(d => <option key={d}>{d}</option>)}
        </select>
      </label>
      <label>Show requests
        <select className={c.selector} value={filter} onChange={e => { setFilter(e.currentTarget.value); setPage(0); }}>
          <option value="all">All selected requests</option><option value="outside">To outside sites</option>
          <option value="fields">With field categories</option><option value="callers">With a caller</option>
          <option value="after">After confirmation on the same page</option>
          <option value="saved">Visits opened with a saved refusal or preference</option>
          <option value="background">Frame, worker or uncertain source</option>
        </select>
      </label>
    </div>
    <p role="status">{items.length ? "Showing " + (start + 1) + " to " + Math.min(items.length, start + size) + " of " + items.length :
      "No selected requests match. Other formats or missing activity may be outside coverage."}</p>
    {items.length > size && <div className={s.actions}>
      <button type="button" aria-disabled={!page} onClick={() => { if (page) setPage(page - 1); }}>Previous requests</button>
      <button type="button" aria-disabled={start + size >= items.length}
        onClick={() => { if (start + size < items.length) setPage(page + 1); }}>Next requests</button>
    </div>}
    {items.slice(start, start + size).map(t => <div className={c.finding} key={t.visit + "-" + t.position}>
      <h4>{t.visit} · #{t.position} · <bdi>{siteLabel(t.destination)}</bdi></h4>
      <p>{t.usable ? "" : "Inconclusive visit · "}{t.owner}{t.ownerSite && " at " + t.ownerSite} · {t.started} ms · {t.method} · {t.delivery}
        {t.status !== null && " · HTTP " + t.status}{t.afterConfirmation && " · after confirmation on the same page"}
        {saved.has(t.visit) && " · opened with a saved choice · " + saved.get(t.visit)}{t.afterScroll && " · after scroll"}</p>
      <p>Recorded GPC header · {t.gpcHeader === null ? "Unknown" : t.gpcHeader ? "Present" : "Absent"}.
        {" "}DNT · {t.dntHeader === null ? "Unknown" : t.dntHeader ? "Present" : "Absent"}.</p>
      <p>{t.format ?? (t.route && ROUTE[t.route]) ?? "Selected request"}{t.events.length ? " · " + t.events.join(", ") : ""}</p>
      <p>{t.fields.length ? "Field categories · " + t.fields.join(", ") : !t.partialFields && "No supported field category identified."}
        {t.partialFields && " Request fields were not fully read."}
        {t.pageMatch && " One field matched the public test page address."}</p>
      {t.chain.length ? <><strong>Caller, then its upstream scripts</strong>
        <ol>{t.chain.map((step, i) => <li key={i}><bdi>{siteLabel(step.site)}</bdi> · script {step.script}
          {step.source ? " · request #" + step.source : " · no unique load"}{step.route && " · " + ROUTE[step.route]}</li>)}</ol>
      </> : <p>No supported caller link.</p>}
      <Sources paths={t.pointers} {...props} />
    </div>)}
  </details>;
}

export function Answers({ bundle, reviews, ...props }: Props & { bundle: Bundle; reviews: ScopeReview[] }) {
  const { report } = props;
  const { rows, brief } = useMemo(() => {
    const host = new URL(bundle.evidence.origin).hostname;
    const rows = report.all.flatMap(s => traces(s, host));
    return { rows, brief: investigationBrief(bundle, report, rows, reviews) };
  }, [bundle, report, reviews]);
  return <section>
    <h3 id="investigation-answers" tabIndex={-1}>Questions about this study</h3>
    <p>Start with one example. Expand any answer to check its limits and the original rows.</p>
    {brief.map(line => <details key={line.id} className={c.answer}>
      <summary>{line.question}</summary>
      <p>{line.answer}</p><p className={s.muted}>{line.limit}</p><p>Alternative to rule out · {alternative(line)}</p><p>{line.next}</p>
      <Sources paths={line.pointers} {...props} />
    </details>)}
    {rows.length > 0 && <Requests records={rows} {...props} />}
  </section>;
}
