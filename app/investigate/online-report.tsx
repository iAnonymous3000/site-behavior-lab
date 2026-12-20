"use client";

import { useMemo, useRef, useState } from "react";
import { channelCounts, requestSummary } from "@/lib/v3/online/activity";
import { analyze, type Analysis } from "@/lib/v3/online/analysis";
import type { Bundle } from "@/lib/v3/online/evidence";
import { DOCUMENT, METRICS, ratio, STOP, type Reference, type Sample } from "@/lib/v3/online/observations";
import { markdown } from "@/lib/v3/online/markdown";
import { destinationLabel, sourceLabel } from "@/lib/v3/online/attribution";
import { ReceiptCheck } from "./receipt-check";
import { downloadText } from "./findings";
import { WindowDetails } from "./journey";
import s from "./investigate.module.css";
import c from "./online.module.css";

type Show = (reference: Reference, trigger: HTMLButtonElement) => void;
const ref = (sample: Sample) => ({ sample, matches: [] });

function Pointers({ items, show }: { items: Reference[]; show: Show }) {
  const choices = new Map<string, Reference>();
  for (const r of items) {
    if (!r.sample.visit) continue;
    const previous = choices.get(r.sample.id);
    choices.set(r.sample.id, previous ? { sample: r.sample, matches: [...new Set([...previous.matches, ...r.matches])],
      initiators: [...(previous.initiators ?? []), ...(r.initiators ?? [])] } : r);
  }
  if (!choices.size) return null;
  return <div className={c.refs}><span>Inspect</span>
    {[...choices.values()].map(r => <button key={r.sample.id} type="button" onClick={event => show(r, event.currentTarget)}
      aria-label={"Inspect " + r.sample.id + " · " + r.sample.step.role}>{r.sample.id}</button>)}
  </div>;
}

function Coverage({ report, show }: { report: Analysis; show: Show }) {
  const { study } = report;
  return <div className={c.coverage}>
    <p><strong>{study.repeat ? "Repeat mode" : "Standard mode"}</strong> · {study.line}</p>
    {study.omissions && <p><strong>Untested</strong> · {study.omissions}</p>}
    <details>
      <summary>Review each check and any omissions</summary>
      <p>A complete visit can still lack a particular signal or a recognizable request. The counts in the findings exclude inconclusive evidence.</p>
      {study.truncated && <p>Some links were outside the discovery limit.</p>}
      <dl>{study.checks.map(check => <div className={c.check} key={check.title}>
        <dt>{check.title}</dt><dd><strong>{check.status}</strong> · {check.reason}
          <Pointers items={check.samples.map(ref)} show={show} /></dd>
      </div>)}</dl>
    </details>
  </div>;
}

function Sequence({ report, show }: { report: Analysis; show: Show }) {
  const [index, setIndex] = useState(0);
  const profile = report.sequence[index];
  if (!profile) return null;
  return <section>
    <h3>From the first choice to reopening</h3>
    <p>Times start just before navigation. The browser opens a new document for the final check.
      ID numbers can only be compared within one test profile.</p>
    {report.sequence.length > 1 && <div className={s.choices}>
      {report.sequence.map((group, i) => <button type="button" key={group.sample.id}
        aria-pressed={index === i} onClick={() => setIndex(i)}>Trial {group.sample.round}</button>)}
    </div>}
    <ol className={c.sequence}>
      {profile.stages.map(item => <li key={item.label + "-" + (item.ref.matches[0]?.position ?? 0)}>
        <div>
          <strong>{item.label}</strong>{item.ms !== null && <span> · {(item.ms / 1000).toFixed(3)} s</span>}
          <div>{item.detail}</div>
          {item.ref.matches.map(r => <p key={r.position} className={s.muted}>{requestSummary(r)}</p>)}
        </div>
        <Pointers items={[item.ref]} show={show} />
      </li>)}
    </ol>
  </section>;
}

function Conditions({ report, show }: { report: Analysis; show: Show }) {
  const second = report.matrix.some(m => m.document === "related");
  const [page, setPage] = useState(second ? "both" : "entry");
  const [key, setKey] = useState("");
  const pattern = report.patterns.find(item => item.key === key);
  const views = report.matrix.filter(m => page === "both" || m.document === page);
  const columns = (Object.keys(METRICS) as (keyof typeof METRICS)[]).filter(k =>
    ["collection", "cookies", "outsiders"].includes(k) || report.matrix.some(m => m.metrics[k].yes));
  return <section>
    <h3>What changed across visits?</h3>
    <p>Each cell counts visits with a match out of conclusive visits. Open a condition to see the underlying requests.
      A persistent cookie can come from an earlier page in that profile.</p>
    {second && <div className={s.choices}>
      <button type="button" aria-pressed={page === "both"} onClick={() => setPage("both")}>Compare both pages</button>
      {(["entry", "related"] as const).map(key => <button key={key} type="button" aria-pressed={key === page}
        onClick={() => setPage(key)}>{DOCUMENT[key]} · {report.matrix.find(m => m.document === key)?.group[0].step.path}</button>)}
    </div>}
    {report.patterns.length > 0 && <label>Inspect one request format and destination
      <select className={c.selector} value={key} onChange={e => setKey(e.currentTarget.value)}>
        <option value="">All supported measurements</option>
        {report.patterns.map(item => <option key={item.key} value={item.key}>{item.service} · {item.destination}</option>)}
      </select>
    </label>}
    {pattern && <p>{pattern.thirdParty ? "Third-party" : "Same-site"} destination · {pattern.profiles.size} profiles with a response.
      {!!pattern.fields.size && " Field categories · " + [...pattern.fields].join(", ")} </p>}
    <div className={s.controlGrid} role="region" tabIndex={0} aria-label="Visits by condition">
      <table>
        <caption>{page === "both" ? "Both pages" : page === "entry" ? "Home" : "Second page"} · Visits with a match</caption>
        <thead><tr><th scope="col">Condition</th>{pattern ? <th scope="col">{pattern.key}</th> : columns.map(k => <th scope="col" key={k}>{METRICS[k]}</th>)}</tr></thead>
        <tbody>{views.map(row => <tr key={row.mode + row.document}>
          <th scope="row">{report.name(row.mode)}
            {page === "both" && <div className={s.muted}>{DOCUMENT[row.document]}</div>}
            <Pointers items={pattern ? channelCounts(pattern, row).refs : columns.flatMap(k => row.metrics[k].refs)} show={show} /></th>
          {pattern ? <td>{ratio(channelCounts(pattern, row))}</td> : columns.map(k => <td key={k}>{ratio(row.metrics[k])}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <p className={s.muted}>Counts of analytics, advertising and other recognized channels need a 2xx response.
      A zero covers only the observed window. Missing or ambiguous evidence is inconclusive.</p>
  </section>;
}

function Documents({ report, bundle, show }: { report: Analysis; bundle: Bundle; show: Show }) {
  const { source } = report;
  return <section>
    <h3>What the site said</h3>
    {!source.noticeFound && <p className={s.notice}>A separate privacy notice could not be checked. It may be elsewhere or use an unsupported format.</p>}
    {source.statements.map(d => <article className={c.quote} key={d.sample.id + d.kind}>
      <blockquote>“{d.quote}”</blockquote>
      <p>{d.review && <strong>Review in context. </strong>}{d.answer}</p>
      <p className={s.muted}><bdi>{bundle.evidence.origin}{d.sample.step.path}</bdi>
        {d.context && <> · {d.context.section} · {d.context.location === "disclosure" ? "collapsed disclosure" : "rendered text"}</>}</p>
      {d.context && <details className={c.evidence}><summary>Passage SHA-256</summary><code>{d.context.sha256}</code></details>}
      <Pointers items={[ref(d.sample), ...d.observations]} show={show} />
    </article>)}
    {!source.statements.length && <p>No complete statement matched the narrow rules for direct comparison.
      Topic mentions alone cannot establish what a site promises.</p>}
    {!!source.named.length && <p>Services with a homepage response and a matching name in the notice · {source.named.join(", ")}.</p>}
    {!!source.unmatched.length && <p>Check the full notice and vendor list for {source.unmatched.join(", ")}.
      The service catalog matched a homepage response, but the inspected notice had no matching name. A service can appear under another name.</p>}
    <p className={s.muted}>These checks use a limited set of sentence patterns. Read the full notice for definitions, scope and exceptions.</p>
    <details><summary>Inspected documents and coverage</summary>
      {bundle.evidence.discovery.map(({ path, visit }, i) => <div className={c.evidence} key={visit.document}>
        <strong>{report.page(report.all[i])}</strong> · <bdi>{bundle.evidence.origin}{path}</bdi>
        {visit.detail?.routedFrom && <p>Localized from <bdi>{visit.detail.routedFrom}</bdi>. Discovery traffic is excluded from trial comparisons.</p>}
        <p>Control · {visit.control} · {visit.incompleteLinks ? "Some links were omitted" : "Top-level links only"}</p>
        {visit.notice ? <>
          {visit.detail && <p>Collapsed disclosures read without clicking · {visit.detail.disclosures}</p>}
          <p>Topics · {visit.notice.topics.join(", ") || "None recognized"}{visit.notice.truncated && " · Text cut short"}</p>
          {visit.notice.identified && <p>{visit.notice.mentioned === null ? "Name comparison unavailable" :
            "Service names recognized · " + (visit.notice.mentioned.join(", ") || "None")}</p>}
          <span className={s.muted}>Normalized text SHA-256 · <code>{visit.notice.sha256}</code></span>
        </> : <p>Document text unavailable.</p>}
        <Pointers items={[ref(report.all[i])]} show={show} />
      </div>)}
    </details>
  </section>;
}

function Recipients({ report, show }: { report: Analysis; show: Show }) {
  const [limit, setLimit] = useState(8);
  return <section>
    <h3>Who did the browser contact?</h3>
    <p>Grouped by registrable domain, including discovery and partial visits.
      The sender may use its own domain for an outside service. Ownership labels are catalog matches.</p>
    <div className={s.controlGrid} role="region" tabIndex={0} aria-label="Destinations and responses">
      <table>
        <caption>{report.recipients.length} recorded domains · Responses may include cache hits</caption>
        <thead><tr><th scope="col">Destination</th><th scope="col">Attempts</th><th scope="col">2xx</th>
          <th scope="col">Scripts</th><th scope="col">POST</th><th scope="col">After confirmation</th></tr></thead>
        <tbody>{report.recipients.slice(0, limit).map(r => <tr key={r.site}>
          <th scope="row"><bdi>{r.site}</bdi>
            <div className={s.muted}>{r.thirdParty ? "Third party" : "Same site"}{r.service && " · " + r.service}</div>
            {!!r.formats.size && <div className={s.muted}>Request patterns · {[...r.formats].join(", ")}</div>}
            <button type="button" onClick={event => show(ref(r.observations[0]), event.currentTarget)}>First record · {r.observations[0].id}</button>
          </th><td>{r.attempts}</td><td>{r.responses}</td><td>{r.scripts}</td><td>{r.posts}</td><td>{r.after}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {report.recipients.length > limit && <button type="button" onClick={() => setLimit(n => n + 20)}>Show more destinations</button>}
    <p className={s.muted}>Script, POST and after-confirmation counts include only successful responses. The last column covers requests
      first observed after confirmation in that document. The timeline below provides stricter timing for decoded events.</p>
  </section>;
}

function Detail({ record }: { record: Reference }) {
  const { sample, matches } = record;
  const v = sample.visit!;
  const o = v.observed;
  return <>
    <p>{sample.step.path} · {sample.step.role} · {sample.reasons.join(", ") || "Visit checks passed"}</p>
    <p>Recognized control · {v.control} · Saved state source · {v.readback ?? "unconfirmed"}
      {v.successMessage && " · Success message observed"}</p>
    {v.after && <p>After scrolling · {v.after.cookies} cookies in this profile, {v.after.thirdParty} third-party,
      {" "}{v.after.persistent} persistent. Page storage · {v.after.local ?? "unknown"} local and {v.after.session ?? "unknown"} session entries.</p>}
    <p>{v.fingerprint ? "Frame signals · " + (v.fingerprint.signals.join(", ") || "None recognized") +
      " · " + v.fingerprint.readable + "/" + v.fingerprint.frames + " frames read" + (v.fingerprint.limited ? " · Partial" : "") : "Frame signals unavailable."}</p>
    {v.detail?.frames.map(f => <p key={f.index}>Frame {f.index} · <bdi>{f.site ?? "Site unknown"}</bdi> · {f.signals.join(", ")}</p>)}
    {!v.detail && <p className={s.muted}>This earlier file has no script call locations or per-frame site labels.</p>}
    {v.detail?.choiceSecure != null && <p>Choice cookie · Secure {v.detail.choiceSecure ? "set" : "absent"}</p>}
    {v.detail?.optOutSecure != null && <p>Telemetry opt-out cookie · Secure {v.detail.optOutSecure ? "set" : "absent"}</p>}
    {v.detail?.confirmedMode && <p>Tag commands at confirmation · {Object.entries(v.detail.confirmedMode).map(([key, value]) =>
      ({ ads: "ad storage", adData: "ad user data", personalization: "ad personalization", analytics: "analytics storage" }[key] ?? key) +
      " " + (value === null ? "unknown" : value ? "granted" : "denied")).join(" · ")}</p>}
    {v.detail && <details key={sample.id + "-" + (record.initiators?.[0]?.request ?? 0)} open={record.initiators?.length ? true : undefined}>
      <summary>Script initiators · {v.detail.initiators.length} responses{v.detail.limitedInitiators ? " · partial" : ""}</summary>
      <p>Direct call sites for successful main-frame requests. Line and column numbers start at 1. Script labels can be supplied by the page. A matching load is a supporting URL match only.</p>
      {v.detail.initiators.map(item => <div key={item.request} className={c.finding}>
        {record.initiators?.includes(item) && <strong>Referenced by this finding</strong>}
        <p>{sourceLabel(item)}<br />{destinationLabel(sample, item)}</p>
      </div>)}
    </details>}
    <details><summary>Domains, decoded formats and link parameters</summary>
      <p>Links with attribution fields · {v.attributionLinks ?? "unknown"} · Third-party links among them · {v.externalAttributionLinks ?? "unknown"}</p>
      {v.incompleteNetwork && <p>Some network activity could not be assessed.</p>}
      {v.beacons.map(b => <p key={b.position}>#{b.position} · {b.format}{b.categories.length > 0 && " · Field categories · " + b.categories.join(", ")}
        {!b.complete && " · Incomplete decoding"}</p>)}
      {v.recipients.map(r => <p key={r.site}><bdi>{r.site}</bdi> · {r.responses} successful responses out of {r.attempts} attempts
        {r.queryEchoes > 0 && " · Query marker matches " + r.queryEchoes}
        {r.fragmentEchoes > 0 && " · Fragment marker matches " + r.fragmentEchoes}</p>)}
    </details>
    <WindowDetails visit={o} path={sample.path + "/observed"}
      matches={matches.map(r => sample.path + "/observed/requests/" + o.requests.indexOf(r))} />
  </>;
}

export function OnlineReport({ bundle, imported = false }: { bundle: Bundle; imported?: boolean }) {
  const report = useMemo(() => analyze(bundle), [bundle]);
  const file = bundle.evidence;
  const [selected, setSelected] = useState<Reference>(() => report.headline.refs.find(r => r.sample.visit) ?? ref(report.all[0]));
  const [expected, setExpected] = useState("");
  const [last, setLast] = useState<HTMLElement | null>(null);
  const focus = useRef<HTMLHeadingElement>(null);
  const show: Show = (r, trigger) => {
    setLast(trigger);
    setSelected(r);
    requestAnimationFrame(() => focus.current?.focus());
  };
  const check = expected.toLowerCase().trim();
  const list = report.all.filter(s => s.visit);
  const limited = list.filter(s => s.reasons.length || s.visit!.incompleteNetwork);
  const name = "investigation-" + file.startedAt.slice(0, 10);
  const headline = report.headline;
  return <article className={c.report} aria-label="Investigation report">
    <header className={c.result}>
      <div className={s.kicker}>{imported ? "Imported evidence · No new visits" : "Online investigation"} · {file.startedAt.slice(0, 10)} UTC</div>
      <h2><bdi>{new URL(file.intent.origin).hostname}</bdi></h2>
      <p>{STOP[file.stop]} · {report.region}</p>
      <p className={s.muted}>{report.coverage}</p>
      <Coverage report={report} show={show} />
    </header>
    {file.stop === "interrupted" && <p className={s.notice} role="status">Partial report. The connection ended before the final check.
      Only finished visits with valid receipts are included. The partial digest was calculated in this tab.</p>}
    <section className={c.lead}>
      <h3>{headline.question}</h3>
      <p>{headline.answer}</p><p className={s.muted}>{headline.limit}</p>
      <Pointers items={headline.refs} show={show} />
      {!!report.highlights.length && <ul className={c.highlights}>{report.highlights.map(item =>
        <li key={item.key}>{item.summary} <button type="button" aria-label={"See evidence · " + item.question}
          onClick={() => document.getElementById("finding-" + item.key)?.focus()}>See evidence</button></li>)}</ul>}
    </section>
    <div className={c.result}>
      <div className={s.actions}>
        <button className={c.primary} type="button" onClick={() => downloadText(JSON.stringify(bundle), name + ".json", "application/json")}>Save evidence JSON</button>
        <button type="button" onClick={() => downloadText(markdown(bundle, report), name + ".md", "text/markdown")}>Save report</button>
      </div>
      <p className={s.muted}>Save before leaving. No share link was created. The files contain the site and document paths.</p>
      <p>{bundle.receipt ? "Signed receipt included. Compare the key below to verify the issuer." :
        "Unsigned evidence. The digest checks integrity only."}</p>
      <details>
        <summary>Check evidence integrity</summary>
        <p>Structure and evidence digest checked. Findings recalculated in this tab.
          Verify against a digest saved separately. A matching digest cannot establish authorship or prove a visit happened.</p>
        <code>{bundle.sha256}</code>
        <label className={c.field}>Expected evidence SHA-256
          <input autoComplete="off" spellCheck={false} maxLength={96} value={expected} onChange={e => setExpected(e.currentTarget.value)} />
        </label>
        <div role="status">{check && (check === bundle.sha256 ? "Digest matches." : "Digest mismatch. Check the original file.")}</div>
        {bundle.receipt && <ReceiptCheck key={bundle.sha256} receipt={bundle.receipt} />}
      </details>
    </div>
    {(limited.length > 0 || file.stop !== "complete") && <details className={s.notice}>
      <summary>{file.stop !== "complete" && "Run stopped early. "}{limited.length} visits with incomplete evidence</summary>
      <p>A missing or interrupted observation is never a clean result. The inventory may include partial visits.</p>
      {limited.map(r => <p key={r.id}>{r.id} · {r.step.path} · {r.reasons.join(", ") || "Network inventory incomplete"}</p>)}
    </details>}
    {report.visitor && <section>
      <h3>{report.visitor.question}</h3>
      <p>{report.visitor.answer}</p><p className={s.muted}>{report.visitor.limit}</p>
      <Pointers items={report.visitor.refs} show={show} />
    </section>}
    <Sequence report={report} show={show} />
    {report.matrix.length > 0 && <Conditions report={report} show={show} />}
    <section>
      <h3>Findings and controls</h3>
      {report.notes.filter(n => n.key !== headline.key || n.answer !== headline.answer).map(n =>
        <div id={n.summary ? "finding-" + n.key : undefined} key={n.key} className={c.finding} tabIndex={n.summary ? -1 : undefined}>
        <h4>{n.question}</h4><p>{n.answer}</p>
        <p className={s.muted}>{n.limit}</p><Pointers items={n.refs} show={show} />
      </div>)}
    </section>
    <Documents report={report} bundle={bundle} show={show} />
    {!!report.recipients.length && <Recipients report={report} show={show} />}
    <section>
      <h3>What to check next</h3>
      <ul>{report.actions.map(q => <li key={q}>{q}</li>)}</ul>
      <h3>How to read this result</h3>
      {report.method.map(q => <p key={q}>{q}</p>)}
      <p>Aliases relate identifiers only within a single profile. D marks discovery. P marks a profile followed by the visit number.</p>
    </section>
    <section>
      <h3 tabIndex={-1} ref={focus}>Visit evidence · {selected.sample.id}</h3>
      <div className={s.actions}>
        <label>Recorded visit
          <select className={c.selector} value={selected.sample.id}
            onChange={e => setSelected(ref(list.find(r => r.id === e.currentTarget.value)!))}>
            {list.map(r => <option key={r.id} value={r.id}>
              {r.id} · {r.profile < 0 ? "Discovery" : report.name(r.mode)} · {report.page(r)} · {r.step.role}
            </option>)}
          </select>
        </label>
        {last && <button type="button" onClick={() => last.focus()}>Back to finding</button>}
      </div>
      <Detail key={selected.sample.id} record={selected} />
    </section>
  </article>;
}
