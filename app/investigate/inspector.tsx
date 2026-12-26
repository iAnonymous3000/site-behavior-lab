"use client";

import { serviceLabelV3 } from "@/lib/v3/policy-names";
import { Component, useMemo, useRef, useState, type ReactNode } from "react";
import { plural } from "@/lib/text-format";
import { describeConsentEvidenceV3, describeFingerprintEvidenceV3, describeUnknownStorageSizesV3 } from "@/lib/v3/report-evidence";
import { describeGpcEvidenceV3, describeVisitComparisonsV3 } from "@/lib/v3/comparison-presentation";
import { countProbeStatusV3, fingerprintCoverageV3, formatDeltaV3 } from "@/lib/v3/count-format";
import { readerNoticesV3 } from "@/lib/v3/reader-notices";
import { ReaderNotes } from "@/app/_components/v3/ReaderNotes";
import { formatLoadOutcomeV3, formatProbeReasonV3, type ProbeCoverageV3, type ScanArmV3, type ScanReportV3 } from "@/lib/v3/schema";
import { typingScopeV3 } from "@/lib/v3/typing-evidence";
import type { ScriptActivity } from "@/lib/v3/local-recording";
import {
  address, compareInspections, groupDestinations, inspectRequests, label, phaseLabel, prepareInspection,
  type InspectionRow
} from "@/lib/v3/inspect";
import { RequestBrowser } from "./requests";
import { findingsV3 } from "@/lib/v3/findings";
import { AnalyticsComparison, Findings } from "./findings";
import s from "./investigate.module.css";

export class VisitReviewBoundary extends Component<{ children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    return this.state.failed ? <p role="alert">Could not display this evidence safely. Check the source report.</p>
      : this.props.children;
  }
}

function condition(arm: ScanArmV3) {
  const settings = arm.conditions;
  const parts = [label(settings.device, 24)];
  if (settings.shieldsMode !== "off") parts.push("Simulated Shields " + label(settings.shieldsMode));
  if (settings.gpcEnabled) parts.push("GPC requested");
  if (settings.consentMode !== "observe") parts.push(label(settings.consentMode) + " requested");
  return parts.join(" · ");
}

export function VisitSwitch({ report, selected, choose }: {
  report: ScanReportV3; selected: number; choose: (visit: number) => void
}) {
  return <div className={s.choices} role="group" aria-label="Recorded visits">
    {[report.leadArm, ...report.comparisonArms].map((arm, i) =>
      <button type="button" key={i} aria-pressed={selected === i} onClick={() => choose(i)}>
        <b>Visit {i + 1}</b> · {condition(arm)}
      </button>)}
  </div>;
}

function Differences({ requests, thirdParty, cookies, added, removed }: {
  requests: number | null; thirdParty: number | null; cookies: number | null;
  added: string[] | null; removed: string[] | null
}) {
  return <div className={s.differences}>
    <div>Requests <b>{formatDeltaV3(requests)}</b></div>
    <div>Third-party requests <b>{formatDeltaV3(thirdParty)}</b></div>
    <div>Cookies <b>{formatDeltaV3(cookies)}</b></div>
    {added && removed ? <>
      <div>New service labels <b>{added.map(v => label(serviceLabelV3(v))).join(", ") || "None"}</b></div>
      <div>Absent service labels <b>{removed.map(v => label(serviceLabelV3(v))).join(", ") || "None"}</b></div>
    </> : <div>Service labels <b>Not comparable</b></div>}
  </div>;
}

export function SavedComparison({ first, second }: { first: ScanReportV3; second: ScanReportV3 }) {
  const diff = useMemo(() => compareInspections(first, second), [first, second]);
  const { reasons, notes, families } = diff.comparability;
  const gaps = new Set([...reasons, ...families.network.reasons, ...families.cookies.reasons, ...families.entities.reasons]);
  return <section className={s.notice} aria-label="File comparison">
    <h3>First visits across files</h3>
    <p>Comparison file minus the first report. The visit selector below only changes the first report’s detail view.</p>
    {!reasons.length && <Differences requests={diff.requests} thirdParty={diff.thirdParty} cookies={diff.cookies}
      added={diff.entitiesAdded} removed={diff.entitiesRemoved} />}
    {[...gaps, ...notes, ...readerNoticesV3(second)].map((note, i) => <p key={i}>{label(note, 800)}</p>)}
  </section>;
}

function Comparisons({ report }: { report: ScanReportV3 }) {
  const { rows, summary, limits } = describeVisitComparisonsV3(report);
  const f = findingsV3(report);
  return <div className={s.stack}>
    <h3>Compared with visit 1</h3>
    <p>{summary} {limits}</p>
    {rows.map(({ heading, delta, note, visit }, i) => <article key={i} className={s.card}>
      <h4>{label(heading)}</h4>
      <p>{label(visit.description, 600)}</p>
      {delta && <Differences requests={delta.requestsDelta} thirdParty={delta.thirdPartyRequestsDelta}
        cookies={delta.cookiesDelta} added={delta.entitiesWithheld ? null : delta.entitiesAdded}
        removed={delta.entitiesWithheld ? null : delta.entitiesRemoved} />}
      <AnalyticsComparison visits={f.visits} index={i + 1} answer={f.comparisons[i].answer} gap={f.comparisons[i].analyticsGap} />
      {note && <p>{label(note, 700)}</p>}
    </article>)}
  </div>;
}

function Coverage({ probe, name }: { probe: ProbeCoverageV3; name: string }) {
  const reason = formatProbeReasonV3(probe.reason);
  return <span>{name} <b>{countProbeStatusV3(probe) ?? "unknown"}</b>{reason && " · " + label(reason)}
    {probe.omittedCount ? " · " + probe.omittedCount + " omitted" : ""}</span>;
}

function Hosts({ arm, rows, open }: { arm: ScanArmV3; rows: InspectionRow[]; open: (host: string) => void }) {
  const groups = groupDestinations(rows);
  return <div className={s.stack}>
    <h3>Destination hosts</h3>
    <p>Rows include attempts. Redirects belong to the final destination’s row. A service or list match cannot
      tell us why a request happened or who received data. Infrastructure can be shared.</p>
    <div className={s.muted}><Coverage probe={arm.probes.cname} name="Alias check" />
      {arm.probes.adblockLists && <> · <Coverage probe={arm.probes.adblockLists} name="Filter lists" /></>}</div>
    {groups.map(({ host, rows: group, services }) => {
      const aliases = arm.cnameCloaks.filter(c => c.host === host);
      return <div key={host} className={s.host}>
        <div>
          <h4 dir="ltr">{label(host)}</h4>
          <div>{[...services].join(", ") || "No service label"} · {group.some(r => r.request.thirdParty) ? "Third party" : "Same site"}</div>
          <div className={s.muted}>{plural(group.filter(r => r.request.shields.matched).length, "list match", "list matches")}
            {" · "}{group.filter(r => r.result === "Blocked").length} blocked
            {" · "}{group.filter(r => r.result === "Service worker").length} service worker
            {" · "}{group.filter(r => r.result === "Unconfirmed" || r.result === "No status").length} uncertain</div>
          {aliases.map((c, i) => <div key={i}>DNS alias → {c.cnameChain.map(v => label(v)).join(" → ")} · {label(c.entity.entity)}</div>)}
        </div>
        <button type="button" onClick={() => open(host)}>
          {group.length} {group.length === 1 ? "request" : "requests"}
          <span className={s.srOnly}> to {label(host)}</span><span aria-hidden="true"> →</span>
        </button>
      </div>;
    })}
    {!groups.length && <p>No destination rows recorded.</p>}
  </div>;
}

function Stored({ report, arm, locate }: { report: ScanReportV3; arm: ScanArmV3; locate: (index: number) => void }) {
  const sizes = describeUnknownStorageSizesV3(arm, report.provenance.scannerVersion);
  return <div className={s.stack}>
    <h3>Cookie snapshots</h3>
    <div className={s.muted}><Coverage name="Cookie capture" probe={arm.probes.cookies} /> · {arm.cookies.length} recorded rows</div>
    <p>Each phase marks when the cookie was observed. A matching name and host can suggest a source.
      A header or script attempt alone cannot prove what set the stored value. Older files may lack these clues.</p>
    {arm.cookies.map((c, i) => {
      const hints = c.observations;
      const index = hints?.responseId === undefined ? -1 : arm.network.findIndex(r => r.id === hints.responseId);
      return <article key={i} className={s.card}>
        <div className={s.kicker}>{phaseLabel(c.phase, arm)} · {c.thirdParty ? "Third party" : "Same site"}</div>
        <h4><bdi>{label(c.name)}</bdi> · <bdi>{label(c.domain)}</bdi></h4>
        <div className={s.muted}>Path <bdi>{label(c.path) || "unknown"}</bdi>
          {c.partitionKey && <> · Partition <bdi>{label(c.partitionKey)}</bdi></>}</div>
        <div>Setter {c.setVia === "http" ? "HTTP" : c.setVia === "js" ? "JavaScript" : "unknown"}
          {c.httpOnly && " · HttpOnly"}{c.secure && " · Secure"}
          {c.sameSite && " · SameSite " + label(c.sameSite)}
          {c.session ? " · Session" : c.ttlDays === 0 ? " · Non-session, rounded to 0 days" : c.ttlDays !== null && " · " + plural(c.ttlDays, "day")}</div>
        {hints?.scriptAttempt && <div>JavaScript attempted a same-name write on this host.</div>}
        {hints?.changedIn && <div>First changed sample · {phaseLabel(hints.changedIn, arm)} (snapshot label).</div>}
        {index >= 0 && <button type="button" onClick={() => locate(index)}>
          Same-name Set-Cookie on request #{index + 1} →</button>}
      </article>;
    })}
    <h3>Storage snapshots</h3>
    <div className={s.muted}><Coverage name="Storage capture" probe={arm.probes.storage} /> · {arm.storage.length} recorded rows</div>
    <p>The phase shows when the scanner first saw a key. It may have been written earlier.
      Earlier samples cover up to 12 frames. Database and cache names are checked only at the end.</p>
    {sizes && <p>{sizes}</p>}
    {arm.storage.map((v, i) => <div key={i} className={s.card}>
      <div className={s.kicker}>{phaseLabel(v.phase, arm)} · {label(v.area)}</div>
      <h4><bdi>{label(v.keyOrStore)}</bdi> · <bdi>{label(v.origin) || label(v.domain)}</bdi></h4>
      <span>{v.thirdParty ? "Third party" : "Same site"} · {v.valueBytes === null ? "Size unknown" : plural(v.valueBytes, "byte")}</span>
    </div>)}
  </div>;
}

function Signals({ report, arm }: { report: ScanReportV3; arm: ScanArmV3 }) {
  return <div className={s.stack}>
    <h3>Consent and privacy signals</h3>
    <div className={s.muted}><Coverage probe={arm.probes.consent} name="Consent check" /></div>
    <p>{describeConsentEvidenceV3(arm.consent)} {describeGpcEvidenceV3(arm)}</p>
    <h3>Form interaction</h3>
    <div className={s.muted}><Coverage probe={arm.probes.keystrokes} name="Typing check" /></div>
    <p>{typingScopeV3(arm)}</p>
    <h3>Browser API activity</h3>
    <div className={s.muted}><Coverage probe={fingerprintCoverageV3(arm)} name="Fingerprinting check" /></div>
    <p>An API call can serve many purposes. These groups cannot prove tracking intent or link a call to a particular request.</p>
    {arm.fingerprinting.map((signal, i) => {
      const { activity, limitation, realms, scriptDomains } = describeFingerprintEvidenceV3(signal, report.provenance.scannerVersion);
      return <article className={s.card} key={i}>
        <h4>{label(signal.kind)}</h4>
        <div>{activity.join(" · ")}</div>
        {realms.length > 0 && <div>Contexts · {realms.map(r => label(r)).join(", ")}</div>}
        {scriptDomains.length > 0 && <div>Scripts · {scriptDomains.map(d => label(d)).join(", ")}</div>}
        {limitation && <p>{limitation}</p>}
      </article>;
    })}
    {!arm.fingerprinting.length && <p>No API groups shown for this visit.</p>}
  </div>;
}

function Scripts({ activity, arm, locate }: { activity: ScriptActivity; arm: ScanArmV3; locate: (index: number) => void }) {
  const positions = new Map(arm.network.map((r, i) => [r.id, i]));
  return <div className={s.stack}>
    <h3>Script activity in this recording</h3>
    <p>Chromium observed JavaScript running under these script addresses. Each address matched one recorded script
      response before redaction. Code can report its own address. A match cannot verify the bytes that ran.</p>
    <p>Coverage is limited to the page target. It may miss frames, workers, inline code, repeats and activity
      outside the samples. Background work can continue during scrolling.</p>
    {(["beforeScroll", "scroll"] as const).map(key => {
      const segment = activity[key];
      const scroll = arm.phases.find(p => p.name === "scroll-interaction");
      return <div className={s.stack} key={key}>
        <h4>{key === "beforeScroll" ? "Load through consent observation" : "Scroll window"} · {segment.state}</h4>
        {key === "scroll" && <div>Scroll step · {scroll?.status ?? "unknown"}</div>}
        {segment.state !== "unavailable" && !segment.requestIds.length && <p>No unique matching response shown.</p>}
        {segment.requestIds.map(id => {
          const index = positions.get(id)!;
          return <div className={s.host} key={id}>
            <div className={s.address} dir="ltr">{address(arm.network[index].url)}</div>
            <button type="button" onClick={() => locate(index)}>Request #{index + 1} →</button>
          </div>;
        })}
      </div>;
    })}
  </div>;
}

type Jump = { kind: "row"; index: number } | { kind: "host"; host: string };
const VIEWS = ["Requests", "Hosts", "Cookies & storage", "Signals", "Script activity", "Compare visits"] as const;

export function VisitInspector({ report, visit, activity, digest }: {
  report: ScanReportV3; visit: number; activity?: ScriptActivity; digest?: string
}) {
  const arm = visit === 0 ? report.leadArm : report.comparisonArms[visit - 1];
  const [view, setView] = useState<typeof VIEWS[number]>("Requests");
  const [jump, setJump] = useState<Jump>();
  const [selection, select] = useState(0);
  const rows = useMemo(() => inspectRequests(report, arm), [report, arm]);
  const nav = useRef<HTMLDivElement>(null);
  function show(tab: typeof VIEWS[number]) {
    setJump(undefined);
    setView(tab);
    const button = nav.current?.querySelector<HTMLButtonElement>('[data-view="'+tab+'"]');
    button?.focus({preventScroll:true});
    nav.current?.scrollIntoView({block:"start"});
  }
  function reveal(target: Jump) {
    select(n => n + 1);
    setJump(target);
    setView("Requests");
  }

  return <section className={s.panel} aria-label="Visit investigation">
    <h3>Visit {visit + 1} <span>· {formatLoadOutcomeV3(arm.loadOutcome)} · {arm.durationMs} ms</span></h3>
    <div className={s.address} dir="ltr">{address(arm.finalUrl)}</div>
    <div className={s.muted}><Coverage probe={arm.probes.network} name="Network capture" />
      {" · "}{condition(arm)} · {label(report.provenance.egressRegion)}</div>
    {activity && <p className={s.notice}>Script profiling was enabled. This can change timing and page behavior.</p>}
    <ReaderNotes report={report} noteClass={s.notice} />
    <Findings report={report} visit={visit} digest={digest} root={activity ? "/report" : ""}
      openHost={host => reveal({ kind: "host", host })}
      openRequest={index=>reveal({kind:"row",index})} show={show} />
    <div ref={nav} className={s.tabs} role="group" aria-label="Investigation views">
      {VIEWS.filter(v => (v !== "Compare visits" || report.comparisonArms.length > 0) &&
        (v !== "Script activity" || activity)).map(v =>
        <button type="button" key={v} data-view={v} aria-pressed={view === v} onClick={() => { setView(v); setJump(undefined); }}>{v}</button>)}
    </div>
    {view === "Requests" && <RequestBrowser key={selection} rows={rows} arm={arm} visit={visit}
      initialHost={jump?.kind === "host" ? jump.host : undefined}
      initialIndex={jump?.kind === "row" ? jump.index : undefined} />}
    {view === "Hosts" && <Hosts rows={rows} arm={arm} open={host => reveal({ kind: "host", host })} />}
    {view === "Cookies & storage" && <Stored report={report} arm={arm} locate={index => reveal({ kind: "row", index })} />}
    {view === "Signals" && <Signals report={report} arm={arm} />}
    {view === "Script activity" && activity && <Scripts activity={activity} arm={arm} locate={index => reveal({ kind: "row", index })} />}
    {view === "Compare visits" && <Comparisons report={report} />}
  </section>;
}

function CheckedInspector({ source, visit }: { source: ScanReportV3; visit: number }) {
  const report = useMemo(() => {
    try { return prepareInspection(source); } catch { return null; }
  }, [source]);
  return report ? <VisitInspector report={report} visit={visit} /> :
    <div role="alert">This report lacks consistent evidence for investigation.</div>;
}

export function EmbeddedInspector({ source, visit }: { source: ScanReportV3; visit: number }) {
  return <VisitReviewBoundary><CheckedInspector source={source} visit={visit} /></VisitReviewBoundary>;
}
