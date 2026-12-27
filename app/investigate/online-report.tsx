"use client";

import { digestInput, incompleteDigest } from "@/lib/v3/cases/digest-input";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { DESTINATION_COUNTS } from "@/lib/v3/online/visit-windows";
import { CompareCopy, PassageReview, usePassageReview, type ReviewCase, type Objections } from "./passage-review";
import { noticeWarning } from "@/lib/v3/online/notice";
import { plural } from "@/lib/text-format";
import { channelCounts, requestSummary } from "@/lib/v3/online/activity";
import { analyze, type Analysis } from "@/lib/v3/online/analysis";
import type { Bundle } from "@/lib/v3/online/evidence";
import { CHOICE_SCOPE, DOCUMENT, METRICS, ratio, requestInventory, STOP, type Reference, type Sample } from "@/lib/v3/online/observations";
import { describeFlow, writerLabel } from "@/lib/v3/online/flow-findings";
import { signalRecord } from "@/lib/v3/online/signal-coverage";
import { incomplete } from "@/lib/v3/online/coverage";
import { pageConflict, pointName, stableExit } from "@/lib/v3/online/location";
import { controlName } from "@/lib/v3/online/record";
import { requiresUS } from "@/lib/v3/online/protocol";
import { markdown } from "@/lib/v3/online/markdown";
import { DomainSource, FederalRegistration } from "@/app/_components/v3/DomainSource";
import { destinationLabel, sourceLabel } from "@/lib/v3/online/attribution";
import { describeParameters } from "@/lib/v3/online/brief";
import { Answers } from "./answers";
import { EvidenceCopy } from "./evidence-copy";
import { NextStep } from "./next-step";
import { ReceiptCheck } from "./receipt-check";
import { downloadText } from "./downloads";
import { WindowDetails } from "./journey";
import s from "./investigate.module.css";
import c from "./online.module.css";

type Show = (reference: Reference, trigger: HTMLButtonElement) => void;
const ref = (sample: Sample) => ({ sample, matches: [] });

function visitStatus(sample: Sample) {
  if (sample.reasons.length) return sample.reasons.join(", ");
  if (!sample.visit) return "Visit missing";
  if (sample.visit.incompleteNetwork) return "Network inventory incomplete";
  return incomplete(sample) ? "Route or request field coverage incomplete" : "Visit checks passed";
}

function Pointers({ items, show }: { items: Reference[]; show: Show }) {
  const choices = new Map<string, Reference>();
  for (const r of items) {
    if (!r.sample.visit) continue;
    const previous = choices.get(r.sample.id);
    choices.set(r.sample.id, previous ? { sample: r.sample, matches: [...new Set([...previous.matches, ...r.matches])],
      recipients: [...new Set([...(previous.recipients ?? []), ...(r.recipients ?? [])])],
      flows: [...new Set([...(previous.flows ?? []), ...(r.flows ?? [])])],
      initiators: [...(previous.initiators ?? []), ...(r.initiators ?? [])] } : r);
  }
  if (!choices.size) return null;
  const buttons = [...choices.values()].map(r => <button key={r.sample.id} type="button"
    onClick={event => show(r, event.currentTarget)}
    aria-label={"Inspect " + r.sample.id + " · " + r.sample.step.role}>{r.sample.id}</button>);
  if (buttons.length <= 4) return <div className={c.refs}><span>Inspect</span>{buttons}</div>;
  return <div className={c.refs}>
    <span>Inspect</span>{buttons[0]}
    <details><summary>{buttons.length - 1} more visits</summary><div className={c.refs}>{buttons.slice(1)}</div></details>
  </div>;
}

function Coverage({ report, show }: { report: Analysis; show: Show }) {
  const { study } = report;
  return <div className={c.coverage}>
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
    <h3 tabIndex={-1}>From the first choice to reopening</h3>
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
    <h3 id="visit-comparison" tabIndex={-1}>What changed across visits?</h3>
    <p>Each cell counts visits with a match out of conclusive visits. Open a condition to see the underlying requests.
      A persistent cookie can come from an earlier page in that profile.{report.sequence.length > 0 && " " + CHOICE_SCOPE}</p>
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
    {pattern && <p>{pattern.thirdParty ? "Third-party" : "Same-site"} destination · {plural(pattern.profiles.size, "profile")} with a response.
      {!!pattern.fields.size && " Field categories · " + [...pattern.fields].join(", ")}
      {pattern.partialFields && " Some fields could not be read."}</p>}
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
      A zero covers only the observed window. Missing or ambiguous evidence is inconclusive.
      Two rounds can show a difference even when a setting has no effect.</p>
    {report.notes.filter(n => n.key.startsWith("variation-") && (page === "both" || n.key === "variation-" + page))
      .map(n => <article key={n.key} className={c.finding}>
        <h4>{n.question}</h4><p>{n.answer}</p>
        <p className={s.muted}>{n.limit}</p><Pointers items={n.refs} show={show} />
      </article>)}
  </section>;
}

function Documents({ report, bundle, show, session }: {
  report: Analysis; bundle: Bundle; show: Show; session: ReturnType<typeof usePassageReview>
}) {
  const { source, study: { notice } } = report;
  const { checks, copy, change } = session;
  const byId = new Map(checks.map(item => [item.id, item]));
  return <section>
    <h3 id="site-statements" tabIndex={-1}>Statements and discovery</h3>
    {notice.status !== "single" && <div className={s.notice}>
      <p>{notice.reason}</p>
      <Pointers items={notice.samples.map(ref)} show={show} />
    </div>}
    <CompareCopy bundle={bundle} checks={checks} copy={copy} change={change} file={session.file} />
    {source.statements.map(d => <article id={"passage-" + d.id} tabIndex={-1} className={c.quote} key={d.id}>
      <strong>{d.id} · {d.task}</strong>
      <blockquote>{d.quote}</blockquote>
      <PassageReview item={byId.get("statement-" + d.id)!} bundle={bundle} session={session} />
      <p>{d.review && <strong>Review in context. </strong>}{d.answer}</p>
      <p className={s.muted}>{d.limit}</p>
      <p><strong>Follow up</strong> · {d.next}</p>
      <p className={s.muted}><bdi>{bundle.evidence.origin}{d.sample.step.path}</bdi>
        {" · "}{report.page(d.sample)}
        {d.date && " · marked " + d.date.label + " " + d.date.day}
        {" · retrieved during the study starting " + bundle.evidence.startedAt}
        {d.context && <> · Inferred topic · {d.context.section} · {d.context.location === "disclosure" ? "collapsed disclosure" : "rendered text"}</>}</p>
      {d.context && <details className={c.evidence}><summary>Passage SHA-256 and source</summary><code>{d.context.sha256}</code><p><code>{d.pointer}</code></p></details>}
      <Pointers items={[ref(d.sample), ...d.observations]} show={show} />
      <NextStep lead={{ domain: new URL(bundle.evidence.origin).hostname, date: bundle.evidence.startedAt.slice(0, 10),
        observation: "The public page at " + d.sample.step.path + " stated “" + d.quote + "” " + d.answer,
        question: "Which tools and pages does this statement cover? " + d.next, limit: d.limit }} />
    </article>)}
    {!!source.withheld.length && <div>
      <h4>Passages that need a closer look</h4>
      <p>These sentences were left out of automatic comparisons. Read the surrounding text before relying on them.</p>
      {source.withheld.map(d => <article key={d.id} className={c.quote}>
        <strong>{d.id} · Check the scope</strong>
        <blockquote>{d.statement.quote}</blockquote>
        <PassageReview item={byId.get("scope-" + d.id)!} bundle={bundle} session={session} />
        <p><bdi>{bundle.evidence.origin}{d.sample.step.path}</bdi>{d.passage.block && " · Text block " + d.passage.block}
          {d.context.block !== d.passage.block && " · Check block " + d.context.block + " as well"}</p>
        <details><summary>Verify against a saved copy</summary>
          {d.passage.sha256 && <p>Passage SHA-256 · <code>{d.passage.sha256}</code></p>}
          {d.context.block !== d.passage.block && <p>Context SHA-256 · <code>{d.context.sha256}</code></p>}
          <code>{d.pointer}</code>
        </details>
        <Pointers items={[ref(d.sample)]} show={show} />
      </article>)}
    </div>}
    {!source.statements.length && !source.withheld.length && <p>No complete statement matched the narrow rules for direct comparison.
      Topic mentions alone cannot establish what a site promises.</p>}
    {!!source.services.length && <>
      <h4>Which services did the documents name?</h4>
      <p>These names come from successful responses on default homepage visits. A match can be an alias,
        an example or an exclusion. Check the purpose and exceptions before drawing a conclusion.</p>
      {source.services.map(item => <div key={item.name} className={c.evidence}>
        <strong>{item.name}</strong>
        <p>{item.answer}</p>
        <details>
          <summary>Check the match · {item.visits.join(", ")}</summary>
          <p>{item.evidence.ref.sample.id} · {item.evidence.basis}</p>
          {item.terms.map(term => <p key={term.id}>{term.id} · Normalized term “{term.alias}”
            {term.weak && " (ambiguous)"} · Text block {term.block} · Block SHA-256 <code>{term.sha256}</code></p>)}
          {item.pointers.map(p => <div key={p}><code>{p}</code></div>)}
          <Pointers items={item.references} show={show} />
        </details>
      </div>)}
    </>}
    <p className={s.muted}>These checks use a limited set of sentence patterns. Read the full notice for definitions, scope and exceptions.</p>
    <details><summary>Inspected documents and coverage</summary>
      {bundle.evidence.discovery.map(({ path, visit }, i) => <div className={c.evidence} key={visit.document}>
        <strong>{report.page(report.all[i])}</strong> · <bdi>{bundle.evidence.origin}{path}</bdi>
        {visit.detail?.routedFrom && <p>Localized from <bdi>{visit.detail.routedFrom}</bdi>. Discovery traffic is excluded from trial comparisons.</p>}
        <p>Control · {controlName(visit.control)} · {visit.incompleteLinks ? "Some links were omitted" : "Top-level links only"}</p>
        {visit.notice ? <>
          {visit.detail && <p>Collapsed disclosures read without clicking · {visit.detail.disclosures}</p>}
          {visit.detail?.review?.linkedFrom && <p>Linked from D{visit.detail.review.linkedFrom} on the same origin.</p>}
          {visit.detail?.review?.date && <p>Document marked {visit.detail.review.date.label} {visit.detail.review.date.day}.</p>}
          {visit.notice.scope && <p>{noticeWarning(visit.notice.scope)} Block SHA-256 · <code>{visit.notice.scope.sha256}</code></p>}
          <p>Topics · {visit.notice.topics.join(", ") || "None recognized"}{visit.notice.truncated && " · Text cut short"}</p>
          {visit.notice.identified && <p>{report.all[i].visit?.notice?.identified !== true ? "Earlier study. Verify the notice manually before comparing names." :
            visit.notice.mentioned === null ? "Name comparison unavailable" :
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
  const body = useRef<HTMLTableSectionElement>(null);
  return <section>
    <h3 id="report-recipients" tabIndex={-1}>Which destinations were recorded?</h3>
    <p>Grouped by registrable domain, including discovery and partial visits. The additional signal pair is excluded.
      Attempts include requests without a confirmed response.
      A site may use its own domain for an outside service. Service names are catalog matches.
      Expand a source to see a documented use or registration. An organization can use several domains.</p>
    <div className={s.controlGrid} role="region" tabIndex={0} aria-label="Destinations and responses">
      <table>
        <caption>{plural(report.recipients.length, "recorded domain")}{report.recipients.length > limit && " · Showing the first " + limit} · Responses may include cache hits</caption>
        <thead><tr><th scope="col">Destination</th><th scope="col">Attempts</th><th scope="col">2xx</th>
          <th scope="col">Scripts</th><th scope="col">POST</th><th scope="col">After confirmation on the same page</th></tr></thead>
        <tbody ref={body}>{report.recipients.slice(0, limit).map(r => <tr key={r.site}>
          <th scope="row"><bdi>{r.site}</bdi>
            <div className={s.muted}>{r.thirdParty ? "Third party" : "Same site"}{r.service && " · " + r.service}</div>
            {!!r.formats.size && <div className={s.muted}>Request patterns · {[...r.formats].join(", ")}</div>}
            <button type="button" onClick={event => show(ref(r.example.sample), event.currentTarget)}>
              {r.responses ? "2xx response" : "Attempt"} · {r.example.sample.id}
            </button>
            <DomainSource site={r.site} source={r.documentation} />
          </th><td>{r.attempts}</td><td>{r.responses}</td><td>{r.scripts}</td><td>{r.posts}</td><td>{r.after}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {report.recipients.length > limit && <button type="button" onClick={() => {
      flushSync(() => setLimit(limit + 20));
      body.current?.rows[limit]?.querySelector("button")?.focus();
    }}>Show more destinations</button>}
    <p className={s.muted}>Script, POST and after-confirmation counts include only successful responses. The last column covers requests
      first observed after confirmation in that document. The refusal timeline provides stricter timing for decoded events.</p>
  </section>;
}

function Detail({ record }: { record: Reference }) {
  const { sample, matches } = record;
  const v = sample.visit!;
  const o = v.observed;
  const signal = signalRecord(v);
  const status = (value: boolean | null) => value === null ? "unknown" : value ? "on" : "off or absent";
  return <>
    {sample.diagnostic && <p className={s.notice}>Additional test · {sample.diagnostic} Excluded from primary counts.</p>}
    <p>{sample.step.path} · {sample.step.role} · {visitStatus(sample)}</p>
    <p>Recognized control · {controlName(v.control)} · Saved state source · {v.readback ?? "unconfirmed"}
      {v.successMessage && " · Success message observed"}</p>
    {v.detail?.scrollMoved !== undefined && <p>{v.detail.scrollMoved
      ? "The page moved during the scroll check." : "The page did not scroll."}</p>}
    {v.after && <p>After the scroll check · {v.after.cookies} cookies in this profile, {v.after.thirdParty} third-party,
      {" "}{v.after.persistent} persistent. Page storage · {v.after.local ?? "unknown"} local and {v.after.session ?? "unknown"} session entries.</p>}
    <p>GPC · document header {status(signal.documentGpc)} · page property {status(signal.pageGpc)}.
      {" "}DNT · document header {status(signal.documentDnt)} · page property {status(signal.pageDnt)}.</p>
    {signal.contexts ? <details>
      <summary>GPC in embedded pages and workers · {signal.contexts.rows.length}{signal.contexts.limited ? " · partial" : ""}</summary>
      <p>Property sampled near the end. Worker and frame signals do not establish how a site handled a request.</p>
      {signal.contexts.rows.map((item, i) => <p key={i}>{item.kind} · <bdi>{item.site ?? "Site unknown"}</bdi> · GPC {item.gpc}</p>)}
      <code>{sample.path + "/detail/review/contexts"}</code>
    </details> : <p>Embedded and worker GPC readings unavailable.</p>}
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
      <summary>Script initiators · {plural(v.detail.initiators.length, "response")}{v.detail.limitedInitiators ? " · partial" : ""}</summary>
      <p>Direct call sites for successful main-frame requests. Line and column numbers start at 1. Script labels can be supplied by the page. A matching load is a supporting URL match only.</p>
      {v.detail.initiators.map(item => <div key={item.request} className={c.finding}>
        {record.initiators?.includes(item) && <strong>Referenced by this finding</strong>}
        <p>{sourceLabel(item)}<br />{destinationLabel(sample, item)}</p>
      </div>)}
    </details>}
    {v.detail?.review?.parameters && <details key={sample.id + "-parameters"} open={record.parameters ? true : undefined}>
      <summary>Request fields across vendors · {v.detail.review.parameters.rows.length} retained</summary>
      <p>These are field and value patterns. They can overlap the requests below. A matching key alone cannot identify a visitor or the purpose of a request.</p>
      {v.detail.review.parameters.rows.map((row, i) => <p key={row.position}>
        {record.parameters?.includes(row) && <strong>Referenced by this finding · </strong>}{describeParameters(row)}
        <br /><code>{sample.path}/detail/review/parameters/rows/{i}</code></p>)}
      {!!v.detail.review.parameters.omitted && <p>Additional rows omitted · {v.detail.review.parameters.omitted}</p>}
    </details>}
    {v.detail?.review && <details key={sample.id + "-flows-" + (record.flows?.[0]?.position ?? 0)}
      open={record.flows?.length ? true : undefined}>
      <summary>Request paths and field categories · {plural(v.detail.review.flows.length, "match", "matches")}</summary>
      <p>{writerLabel(v)}</p>
      <p>Selected successful requests from pages, frames and workers where supported. An unattributed request may come from a page or worker. Caller labels come from the browser. A name match alone cannot identify the value or purpose. HTTP headers can set, overwrite or delete cookies.</p>
      {(v.detail.review.limited || v.detail.review.incompleteRoutes || v.detail.review.incompleteFields) &&
        <p className={s.notice}>Some {v.detail.review.limited ? "routes" : "request bodies"} could not be assessed.</p>}
      {v.detail.review.flows.map((item, index) => <div key={item.position} className={c.finding}>
        {record.flows?.includes(item) && <strong>Referenced by this finding</strong>}
        <p>{describeFlow(sample, item)}</p><code>{sample.path}/detail/review/flows/{index}</code>
      </div>)}
    </details>}
    <details key={sample.id + "-domains-" + (record.recipients?.length ?? 0)} open={record.recipients?.length ? true : undefined}>
      <summary>Domains, decoded formats and link parameters</summary>
      <p>Links with attribution fields · {v.attributionLinks ?? "unknown"} · Third-party links among them · {v.externalAttributionLinks ?? "unknown"}</p>
      {v.incompleteNetwork && <p>Some network activity could not be assessed.</p>}
      {v.beacons.map(b => <p key={b.position}>#{b.position} · {b.format}{b.categories.length > 0 && " · Field categories · " + b.categories.join(", ")}
        {!b.complete && " · Incomplete decoding"}</p>)}
      {v.recipients.map((r, index) => <p key={r.site}>
        {record.recipients?.includes(r) && <strong>Referenced by this finding · </strong>}
        <bdi>{r.site}</bdi> · {plural(r.responses, "2xx response")} out of {plural(r.attempts, "attempt")}
        {r.queryEchoes > 0 && " · Query marker matches " + r.queryEchoes}
        {r.fragmentEchoes > 0 && " · Fragment marker matches " + r.fragmentEchoes}
        <br /><code>{sample.path}/recipients/{index}</code></p>)}
    </details>
    <WindowDetails visit={o} inventory={requestInventory(v)} path={sample.path + "/observed"}
      matches={matches.map(r => sample.path + "/observed/requests/" + o.requests.indexOf(r))} />
  </>;
}

export function OnlineReport({ bundle, original, imported = false, onSaveConfirmation, children, reviewCase }: {
  bundle: Bundle; original?: string; imported?: boolean; onSaveConfirmation?: (confirmed: boolean) => void; children?: ReactNode | ((objections: Objections) => ReactNode); reviewCase?: ReviewCase;
}) {
  const raw = useMemo(() => original ?? JSON.stringify(bundle), [bundle, original]);
  const report = useMemo(() => analyze(bundle), [bundle]);
  const session = usePassageReview(bundle, report, reviewCase);
  const file = bundle.evidence;
  const [selected, setSelected] = useState<Reference>(() => report.headline.refs.find(r => r.sample.visit) ?? ref(report.all[0]));
  const [expected, setExpected] = useState("");
  const [downloadRequested, setDownloadRequested] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const [last, setLast] = useState<{ trigger: HTMLButtonElement; heading?: HTMLElement | null } | null>(null);
  const focus = useRef<HTMLHeadingElement>(null);
  const show: Show = (r, trigger) => {
    const heading = trigger.closest("section, details")?.querySelector<HTMLElement>("h3, summary");
    setLast({ trigger, heading });
    setSelected(r);
    requestAnimationFrame(() => focus.current?.focus());
  };
  const back = () => {
    if (!last) return;
    const target = last.trigger.isConnected ? last.trigger : last.heading?.isConnected ? last.heading : title.current;
    for (let node: HTMLElement | null = target; node; node = node.parentElement) {
      if (node instanceof HTMLDetailsElement) node.open = true;
    }
    target?.focus();
  };
  const check = digestInput(expected);
  const list = report.all.filter(s => s.visit);
  const limited = list.filter(incomplete);
  const missing = report.all.length - list.length;
  const name = "investigation-" + file.startedAt.slice(0, 10);
  const { headline, flagged, government } = report;
  const office = government?.match;
  const jump = (target: string) => {
    const element = document.getElementById(target);
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "start" });
  };
  return <article className={c.report} aria-label="Investigation report">
    <header className={c.result}>
      <div className={s.kicker}>{imported ? "Imported evidence · No new visits" : "Online investigation"} · {file.startedAt.slice(0, 10)} UTC</div>
      <h2 ref={title} tabIndex={-1}><bdi>{new URL(file.intent.origin).hostname}</bdi></h2>
      <p className="print-only">Printed selection · Other visits and filtered or paged results may be omitted. Keep the evidence JSON.</p>
      <p>{STOP[file.stop]} · {report.region}</p>
      {file.location && <details>
        <summary>How the scanner location was checked</summary>
        <p>Container country · {file.location.placement ?? "Unknown"}.
          {" "}Before · {file.location.before ? pointName(file.location.before) : "Unknown"}.
          {" "}After · {file.location.after ? pointName(file.location.after) : "Unknown"}.</p>
        <p>The scanner checks its route to our edge when managed placement is available. Both checks must agree with the placement country and with each other.
          A state code is a network estimate. The website may see a different route or apply a different policy.</p>
        <code>/evidence/location</code>
      </details>}
      {requiresUS(file.intent) && (!stableExit(file.location) || pageConflict(file)) && <p className={s.notice}>
        US start requested. Location evidence is incomplete or conflicting. The study cannot establish a US visitor experience.
      </p>}
      <p className={s.muted}>{report.coverage}</p>
      <p><strong>{report.study.repeat ? "Repeat mode" : "Standard mode"}</strong> · {report.study.line}</p>
    </header>
    {file.stop === "interrupted" && <p className={s.notice} role="status">Partial report.
      Only finished visits that passed consistency checks are included. The partial digest was calculated in this tab.</p>}
    <section className={c.lead}>
      <h3 tabIndex={-1}>{headline.question}</h3>
      <p>{headline.answer}</p><p className={s.muted}>{headline.limit}</p>
      {flagged?.signalLead && <div className={c.passage}>
        {headline.key !== flagged.kind && <><p>{flagged.signalLead.answer}</p><p className={s.muted}>{flagged.limit}</p></>}
        <button type="button" onClick={() => jump("passage-" + flagged.id)}>Check the exact statement · {flagged.id}</button>
      </div>}
      <Pointers items={headline.refs} show={show} />
      {!!report.highlights.length && <ul className={c.highlights}>{report.highlights.map(item =>
        <li key={item.key}>{item.summary} <button type="button" aria-label={"See evidence · " + item.question}
          onClick={() => jump("finding-" + item.key)}>See evidence</button></li>)}</ul>}
    </section>
    <Coverage report={report} show={show} />
    <nav className={c.outline} aria-label="Report sections">
      <button type="button" onClick={() => jump("investigation-answers")}>Quick answers</button>
      <button type="button" onClick={() => jump("site-statements")}>Site statements</button>
      {report.matrix.length > 0 && <button type="button" onClick={() => jump("visit-comparison")}>Compare visits</button>}
      <button type="button" onClick={() => jump("report-findings")}>All findings</button>
      {!!report.recipients.length && <button type="button" onClick={() => jump("report-recipients")}>Destinations</button>}
      <button type="button" onClick={() => jump("report-next")}>Next steps</button>
    </nav>
    <div className={c.result}>
      <div className={s.actions}>
        <button className={c.primary} type="button" onClick={() => {
          downloadText(raw, name + ".json", "application/json");
          setDownloadRequested(true);
        }}>Save evidence JSON</button>
        <button type="button" onClick={() => downloadText(markdown(bundle, report, session.reviews), name + ".md", "text/markdown")}>Save report</button>
      </div>
      <p className={s.muted}>Check that your evidence JSON downloaded before leaving. No share link was created. The files contain the site and document paths.</p>
      {onSaveConfirmation && downloadRequested && <label className={c.saveCheck}>
        <input type="checkbox" autoComplete="off" onChange={e => onSaveConfirmation(e.currentTarget.checked)} />
        <span>I checked that the evidence JSON was saved. Turn off the warning when I leave or clear this report.</span>
      </label>}
      <p>{bundle.receipt ? "Signed receipt included. Compare the key below to verify the issuer." :
        "Unsigned evidence. The digest checks integrity only."}</p>
      <EvidenceCopy key={bundle.sha256 + JSON.stringify(session.reviews)} studies={[{ raw, bundle, reviews: session.reviews }]} />
      <details>
        <summary>Check evidence integrity</summary>
        <p>Structure and evidence digest checked. Findings recalculated in this tab.
          Verify against a digest saved separately. A matching digest cannot establish authorship or prove a visit happened.</p>
        <code>{bundle.sha256}</code>
        <label className={c.field}>Expected evidence SHA-256
          <input autoComplete="off" spellCheck={false} value={expected} onChange={e => setExpected(e.currentTarget.value)} />
        </label>
        <div role="status">{check === null ? incompleteDigest : check && (check === bundle.sha256 ? "Digest matches." : "Digest mismatch. Check the original file.")}</div>
        {bundle.receipt && <ReceiptCheck key={bundle.sha256} receipt={bundle.receipt} />}
      </details>
    </div>
    {typeof children === "function" ? children(session.objections) : children}
    {(missing > 0 || limited.length > 0 || file.stop !== "complete") && <details className={s.notice}>
      <summary>{file.stop !== "complete" && "Run stopped early. "}
        {missing > 0 && plural(missing, "scheduled visit") + " missing · "}
        {plural(limited.length, "recorded visit")} with gaps</summary>
      <p>A missing or interrupted observation is never a clean result. The inventory may include partial visits.</p>
      {limited.map(r => <p key={r.id}>{r.id} · {r.step.path} · {visitStatus(r)}</p>)}
    </details>}
    <Answers reviews={session.reviews} key={"answers-" + bundle.sha256} bundle={bundle} report={report} show={show} />
    {report.visitor && <section>
      <h3 tabIndex={-1}>{report.visitor.question}</h3>
      <p>{report.visitor.intro}</p><p className={s.muted}>{report.visitor.limit}</p>
      {report.visitor.sections.map(section => <div className={c.finding} key={section.mode}>
        <p>{section.answer}</p><Pointers items={section.refs} show={show} />
      </div>)}
      <details><summary>Inspect each page, time window and outside response</summary>
        {report.visitor.windows.map((row, i) => <div className={c.finding} key={i}>
          <h4>{row.question}</h4><p>{row.answer}</p>
          {!!row.outside.details.length && <details>
            <summary>Compare destination counts · {row.outside.details.length}</summary>
            <p>{DESTINATION_COUNTS}</p>
            <ul>{row.outside.details.map(d => <li key={d.site}><bdi>{d.detail}</bdi></li>)}</ul>
          </details>}
          <Pointers items={row.refs} show={show} />
        </div>)}
      </details>
      <p>{report.visitor.next}</p><p className={s.muted}>Interpretation · {report.visitor.reader}</p>
    </section>}
    {/* The imported study’s case controls are siblings keyed by the same study digest. */}
    <Documents session={session} key={"documents-" + bundle.sha256} report={report} bundle={bundle} show={show} />
    <Sequence report={report} show={show} />
    {report.matrix.length > 0 && <Conditions report={report} show={show} />}
    <section>
      <h3 id="report-findings" tabIndex={-1}>Findings and controls</h3>
      {report.notes.filter(n => !n.key.startsWith("variation-") && (n.key !== headline.key || n.answer !== headline.answer)).map(n =>
        <div id={n.summary ? "finding-" + n.key : undefined} key={n.key} className={c.finding} tabIndex={n.summary ? -1 : undefined}>
        <h4>{n.question}</h4><p>{n.answer}</p>
        <p className={s.muted}>{n.limit}</p><Pointers items={n.refs} show={show} />
      </div>)}
    </section>
    {!!report.recipients.length && <Recipients report={report} show={show} />}
    <section>
      <h3 id="report-next" tabIndex={-1}>What to check next</h3>
      <ul>{report.actions.map(q => <li key={q}>{q}</li>)}</ul>
      {government && <div className={c.finding}>
        <h4>Which public office should I ask?</h4>
        {office ? <p>The federal directory listed <bdi>{office.domain}</bdi> under {office.agency}
          {" "}on {office.scanned.slice(0, 10)}. <a href={office.source} target="_blank" rel="noreferrer">Directory source (new tab)</a>.</p> :
          <p>The domain suggests a public service. No exact match was found in the local federal directory.</p>}
        <p>{government.limit}</p>
        {report.registration && <FederalRegistration record={report.registration} />}
        {office && <p>Directory SHA-256 · <code>{office.sha256}</code></p>}
      </div>}
      <NextStep lead={{ domain: new URL(file.origin).hostname, agency: office?.agency, date: file.startedAt.slice(0, 10),
        question: "Can you clarify this question and identify the applicable settings? " + headline.question,
        observation: headline.answer, limit: headline.limit }} />
      <h3 tabIndex={-1}>How to read this result</h3>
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
              {r.id} · {r.profile < 0 ? "Discovery" : report.name(r.mode)} · {report.page(r)} · {r.step.role}{r.diagnostic ? " · additional test" : ""}
            </option>)}
          </select>
        </label>
        {last && <button type="button" onClick={back}>Back to finding</button>}
      </div>
      <Detail key={selected.sample.id} record={selected} />
    </section>
  </article>;
}
