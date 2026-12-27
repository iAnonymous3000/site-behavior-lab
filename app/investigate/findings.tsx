import { useMemo } from "react";
import { analyticsResponseRowsV3 } from "@/lib/v3/analytics-evidence";
import { BEACON_LIMIT, findingsV3, visitSentence, type VisitFinding } from "@/lib/v3/findings";
import { PolicyVerification } from "@/app/_components/v3/PolicyVerification";
import { RequestBreakdown } from "@/app/_components/v3/RequestBreakdown";
import { staticAssetPath } from "@/app/client-runtime";
import { policyReading } from "@/lib/v3/report-evidence";
import { timingDescription } from "@/lib/v3/visit-timing";
import { label } from "@/lib/v3/inspect";
import type { ScanReportV3 } from "@/lib/v3/schema";
import s from "./investigate.module.css";
import { downloadJson } from "./downloads";

function amount(n: number | null, complete: boolean) {
  return n === null ? "Unknown" : (complete ? "" : "≥ ") + n;
}

export function AnalyticsComparison({ visits, index, answer, gap }: {
  visits: VisitFinding[]; index: number; answer: string | null; gap: string | null
}) {
  if (!answer) return <p>{gap ?? "Analytics comparison withheld."}</p>;
  const [a,b] = [visits[0], visits[index]];
  return <p><strong>{answer}</strong> Same-site matches {a.analytics.sameSiteRequests} → {b.analytics.sameSiteRequests}.
    {" "}Requests matched by message decoders {a.analytics.allRequests} → {b.analytics.allRequests}.</p>;
}

export function Findings({ report, visit, openHost, openRequest, show, digest, root }: {
  digest?: string; root: string;
  report: ScanReportV3; visit: number; openHost: (host: string) => void;
  openRequest: (index: number) => void; show: (tab: "Signals" | "Cookies & storage" | "Hosts") => void
}) {
  const file = useMemo(() => findingsV3(report), [report]);
  const v = file.visits[visit];
  const arm = visit ? report.comparisonArms[visit - 1] : report.leadArm;
  const other = file.comparisons[visit - 1];
  const reading = policyReading(arm);
  const timing = timingDescription(arm, visit ? report.leadArm : undefined);
  const groups = v.analytics.groups;
  const responses = useMemo(() => analyticsResponseRowsV3(v.analytics), [v.analytics]);
  const hosts = useMemo(() => new Set(arm.network.map(r => r.domain)), [arm]);
  return <section className={s.findings} aria-label="Privacy findings">
    <div className={s.kicker}>What did this visit reveal?</div>
    <h4>{v.answer}</h4>
    <p>{visitSentence(v)}{v.blocked ? " The browser also recorded " + amount(v.blocked, v.networkComplete) +
      (v.blocked === 1 ? " blocked request." : " blocked requests.") : ""}</p>
    {!!v.hostCoverage?.examples.length && <details className={s.questions}>
      <summary>{v.hostCoverage.withoutSummary === null ? "Check outside responses" : "Check hosts without a beacon summary"}</summary>
      <p>Examples from this visit. Responses can come from cache. Missing summaries can reflect unsupported formats or incomplete capture.</p>
      <div className={s.actions}>{v.hostCoverage.examples.map(({ index }) =>
        <button key={index} type="button" onClick={() => openRequest(index)}>
          <bdi>{label(arm.network[index].domain)}</bdi> · #{index + 1} →
        </button>)}</div>
    </details>}
    {file.review && <p className={s.notice}>{file.review.finding} {file.review.limit}{" "}
      <a href={staticAssetPath(file.review.path)}>Read the document review</a>.</p>}
    {timing && <p className={s.muted}>Visit {v.visit}{timing}</p>}
    <RequestBreakdown arm={arm} counts={v.requestBreakdown} openRequest={openRequest} />
    {other && <AnalyticsComparison visits={file.visits} index={visit} answer={other.answer} gap={other.analyticsGap} />}
    {!visit && file.comparisons.length > 0 && <div className={s.related}>
      {file.comparisons.map(c => {
        const row = file.visits[c.visit-1];
        const setting = row.gpcRequested ? "GPC requested" : row.shields !== "off" ? "Simulated Shields " + row.shields : "Comparison";
        return <p key={c.visit}><strong>Visit {c.visit} · {setting}</strong> · {c.answer ?? c.analyticsGap}
          {c.answer && <> ({row.analytics.sameSiteRequests} same-site matches)</>}</p>;
      })}
      <p className={s.muted}>One visit per condition. Differences in timing or content can also change results.</p>
    </div>}
    {!!groups.length && <div className={s.collectors}>
      {groups.map(group => {
        const b = arm.beacons[group.index];
        const response = responses.get(group.index);
        return <div key={group.index} className={s.collector}>
          <div>
            <div><strong><bdi>{label(b.endpointHost)}</bdi></strong> · {group.sameSite ? "Same site" : "Third party"} · {group.ga4 ? "GA4 pattern" : label(b.product || b.format)}</div>
            <div>{group.requests} {group.requests === 1 ? "request" : "requests"}
              {group.events.length > 0 && " · " + group.events.join(", ")}
              {group.scrollDepths.length > 0 && " · " + group.scrollDepths.join("%, ") + "%"}
              {!group.complete && " · partially decoded"}</div>
            {(group.onLoad || group.duringScroll) && <div>Observed during {[group.onLoad && "page load", group.duringScroll && "the scroll window"].filter(Boolean).join(" and ")}</div>}
            {group.contactFields.length > 0 && <div>Populated field categories · {group.contactFields.join(", ")}. The actual values are unknown.</div>}
            {group.analyticsStorage.length > 0 &&
              <div>Analytics storage signal · {group.analyticsStorage.join(" and ")}</div>}
          </div>
          {response !== undefined && <button type="button" onClick={() => openRequest(response)}>
            View 2xx response · row {response + 1}</button>}
          {hosts.has(b.endpointHost) && <button type="button" onClick={() => openHost(b.endpointHost)}>
            Inspect host<span className={s.srOnly}> {label(b.endpointHost)}</span> →</button>}
        </div>;
      })}
    </div>}
    <p className={s.muted}>{v.clicked ? "The scanner recorded a click. A saved refusal and reload were not tested together."
      : v.clicked === false ? "No consent click was recorded. This visit cannot tell us what happens after a refusal."
      : "Consent evidence is incomplete. A saved refusal and reload were not tested."}</p>
    <div className={s.questions}>
      {v.questions.map(q=>{
        const tab = q.topic === "storage" ? "Cookies & storage" :
          q.topic === "destinations" || q.topic === "alias" || q.topic === "before-choice" ? "Hosts" : "Signals";
        return <details key={q.topic}>
          <summary>{q.question}</summary>
          <p>{q.answer}</p>
          {q.exampleRequests.length>0 && <div className={s.actions}>
            {q.exampleRequests.map(n=><button type="button" key={n} onClick={()=>openRequest(n)}>
              <bdi>{label(arm.network[n].domain)}</bdi> · #{n+1} →
            </button>)}
          </div>}
          <p className={s.muted}>{q.limit}</p>
          <p><code>{q.evidence[0]}</code></p>
          <button type="button" onClick={()=>show(tab)}>Inspect {tab.toLowerCase()} →</button>
        </details>;
      })}
    </div>
    <details>
      <summary>Evidence and limits</summary>
      <p>{BEACON_LIMIT} Host results include other traffic. A decoded event may belong to a redirect.
        Check request status, blocking and service worker handling separately.</p>
      <p>Consent signals describe tag settings. They cannot prove what a person chose or whether a cookie was sent.
        Only selected event names appear here.</p>
      <p>Evidence in the report · <code>{v.path}/beacons</code> · <code>{v.path}/network</code> · <code>{v.path}/consent</code></p>
      {v.policy && <div>
        <strong>Policy cross-check</strong>
        <p>{reading.summary} Check linked documents, exceptions and regional defaults.</p>
        {v.policy.claims.map((c, i) => <div key={c.path}>
          <blockquote>{label(arm.policy?.claims[i]?.quote, 480)}</blockquote>
          <p>{c.topic === "no-cookies" || c.topic === "no-third-party-cookies"
            ? "Check cookie scope, names and timing in Cookies & storage."
            : c.topic === "honors-gpc" ? "Check the header and page signal, then compare visits. The signal does not prohibit every request."
            : "The browser cannot establish sale or onward sharing."} <code>{c.path}</code></p>
        </div>)}
        {reading.review.map((p, i) => <div key={i}>
          <p>For review only · offset {p.offset}</p>
          <blockquote>{label(p.quote, 480)}</blockquote>
        </div>)}
        {arm.policy && <PolicyVerification key={visit + "-" + arm.policy.textSha256} policy={arm.policy} />}
      </div>}
      <p>A single visit per condition cannot establish cause. Repeat with a fresh profile, then test a saved refusal in the same profile.</p>
      <button type="button" onClick={() => downloadJson({sourceSha256:digest ?? null,root,...file}, "visit-findings.json")}>Export findings for all visits</button>
      <p className={s.muted}>Includes evidence positions and selected observations without addresses.
        {digest ? " The file digest can identify the source." : " Open an original file to include its digest."}
        {root && " Pointers in a recording start at /report."} Keep the original privately.</p>
    </details>
  </section>;
}
