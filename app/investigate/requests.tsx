import { serviceLabelV3 } from "@/lib/v3/policy-names";
import { useEffect, useMemo, useRef, useState } from "react";
import { plural } from "@/lib/text-format";
import {
  FILTERS, address, filterRequests, inspectionNotes, label, phaseLabel, type InspectionFilter, type InspectionRow
} from "@/lib/v3/inspect";
import { redirectLabelV3, incompleteStackV3, formatProbeReasonV3, type ScanArmV3 } from "@/lib/v3/schema";
import { downloadJson } from "./downloads";
import s from "./investigate.module.css";

const PAGE_SIZE = 10;

function downloadNotes(arm: ScanArmV3, visit: number, rows: InspectionRow[]) {
  downloadJson(inspectionNotes(arm, visit, rows), "visit-request-notes.json");
}

function Details({ row, search, arm }: { arm: ScanArmV3; row: InspectionRow; search: (text: string) => void }) {
  const { request, index, result, url, script, timing } = row;
  const { requestHeaders: sent, responseHeaders: response, initiator, entity, shields, redirectChain } = request;
  const policies = [
    response.contentSecurityPolicyPresent && "Content-Security-Policy",
    response.strictTransportSecurityPresent && "Strict-Transport-Security",
    response.permissionsPolicyPresent && "Permissions-Policy"
  ].filter(Boolean).join(", ");
  return <>
    <div className={s.kicker}>Request #{index + 1} · {phaseLabel(request.phase, arm)}</div>
    <h4>{label(request.method)} · {label(request.resourceType)} · {result} {request.status || ""}</h4>
    <div className={s.muted}>Start {request.startedAtMs} ms · {request.durationMs === null ? "Duration unknown" :
      request.durationMs + " ms elapsed"}{timing && " · " + timing}</div>
    <ol className={s.chain}>
      <li><b>Initiator</b> · {label(initiator?.type) || "Unknown"}
        {initiator?.workerType && " · " + label(initiator.workerType) + " worker"}
        <div className={s.address} dir="ltr">{script || label(initiator?.scriptDomain) || "No script address supplied"}</div>
        {initiator?.callStack?.length ? <details>
          <summary>{initiator.callStack.length} stack {initiator.callStack.length === 1 ? "frame" : "frames"}</summary>
          {incompleteStackV3(initiator) && <p>This stack may omit callers. The starting script is uncertain.</p>}
          {initiator.callStack.map((frame, i) =>
            <div key={i} className={s.frame}>
              <bdi>{label(frame.functionName) || "Unnamed frame"}</bdi>
              {frame.line !== undefined && frame.line >= 0 && " · line " + frame.line}
              {frame.column !== undefined && frame.column >= 0 && " · column " + frame.column}
              <div className={s.address} dir="ltr">{address(frame.url)}</div>
            </div>)}
        </details> : <div className={s.muted}>No stack recorded</div>}
        {script && <button className={s.find} type="button" onClick={() => search(script)}>Find this script address</button>}
      </li>
      {redirectChain.map((hop, i) => <li key={i}><b>Redirect {i + 1}</b> · {redirectLabelV3(request.redirectHops?.[i])}
        <div className={s.address} dir="ltr">{address(hop)}</div></li>)}
      <li><b>Destination</b> · {request.thirdParty ? "Third party" : "Same site"}
        <div className={s.address} dir="ltr">{url}</div>
      </li>
    </ol>
    <dl className={s.facts}>
      {request.postBodyKnownEmpty && <><dt>Request body</dt><dd>Empty POST confirmed by the outgoing Content-Length.</dd></>}
      <dt>Service</dt><dd>{entity ? label(serviceLabelV3(entity.entity, request)) : "No label"}
        {entity && <div className={s.muted}>{label(entity.parentOrg)} · {label(entity.category)} · {label(entity.confidence)}</div>}</dd>
      <dt>Filter list</dt><dd>{shields.matched ? label(shields.list) || "Match recorded" : "No match recorded"}
        {shields.exception && " · exception"}{shields.blocked && " · blocked"}</dd>
      <dt>Sec-GPC</dt><dd>{label(sent.secGpc) || "Not recorded"}</dd>
      <dt>Referrer origin</dt><dd>{label(sent.refererOrigin) || "Not recorded"}</dd>
      <dt>Referrer policy</dt><dd>{label(response.referrerPolicy) || "Not recorded"}</dd>
      <dt>Policies seen</dt><dd>{policies || "None recorded"}</dd>
      <dt>Set-Cookie</dt><dd>{response.setCookieCount === undefined ? "No count recorded" :
        plural(response.setCookieCount, "header")}
        {response.blockedSetCookieCount !== undefined && " · " + response.blockedSetCookieCount + " explicitly rejected"}</dd>
    </dl>
    <details>
      <summary>Other recorded headers</summary>
      <dl className={s.facts}>
        <dt>Origin</dt><dd>{label(sent.origin) || "Not recorded"}</dd>
        <dt>Fetch site</dt><dd>{label(sent.secFetchSite) || "Not recorded"}</dd>
        <dt>Do Not Track</dt><dd>{label(sent.dnt) || "Not recorded"}</dd>
        <dt>Cache control</dt><dd>{label(response.cacheControl) || "Not recorded"}</dd>
        <dt>ETag</dt><dd>{response.etagPresent ? "Present" : "Not recorded"}</dd>
        <dt>CORS origin</dt><dd>{label(response.accessControlAllowOrigin) || "Not recorded"}</dd>
        <dt>Credentials</dt><dd>{response.accessControlAllowCredentials ? "Allowed by header" : "Not recorded"}</dd>
        <dt>Clear site data</dt><dd>{label(response.clearSiteData) || "Not recorded"}</dd>
      </dl>
    </details>
    {redirectChain.length > 0 && <p>Headers may describe an earlier hop. A blocked destination does not rule out earlier contact.</p>}
    {result === "Local permission check" && <p>The browser automation answered this check locally. The row cannot establish server contact.</p>}
    {result === "Service worker" && <p>A service worker answered this request. It may have used a local response.</p>}
    <p className={s.muted}>Different scripts can share a redacted address. A stack cannot prove intent.
      Headers alone cannot show whether a cookie was stored.</p>
  </>;
}

export function RequestBrowser({ rows, arm, visit, initialHost, initialIndex }: {
  rows: InspectionRow[]; arm: ScanArmV3; visit: number; initialHost?: string; initialIndex?: number
}) {
  const [query, setQuery] = useState("");
  const [host, setHost] = useState(initialHost);
  const [filter, setFilter] = useState<InspectionFilter>("All");
  const [phase, setPhase] = useState("");
  const [selected, setSelected] = useState(initialIndex);
  const [page, setPage] = useState(() =>
    Math.floor(Math.max(0, rows.findIndex(r => r.index === initialIndex)) / PAGE_SIZE));
  const details = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLButtonElement>(null);

  const matches = useMemo(() => {
    const filtered = filterRequests(rows, query, filter, phase);
    return host === undefined ? filtered : filtered.filter(r => r.request.domain === host);
  }, [rows, query, filter, phase, host]);
  const limit = Math.max(1, ...rows.map(r => r.request.startedAtMs + (r.request.durationMs ?? 0)));
  const start = page * PAGE_SIZE;
  const list = matches.slice(start, start + PAGE_SIZE);
  const atEnd = start + list.length >= matches.length;
  const active = list.find(r => r.index === selected) ?? list[0];
  useEffect(() => { details.current?.scrollTo({ top: 0 }); }, [active]);
  useEffect(() => {
    if (initialIndex === undefined && initialHost === undefined) return;
    const target = initialHost !== undefined ? search.current : details.current;
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:"start"});
  }, [initialIndex, initialHost]);
  const firstPage = () => { setPage(0); setSelected(undefined); };
  const clear = () => { setQuery(""); setHost(undefined); setFilter("All"); setPhase(""); firstPage(); };
  return <div className={s.stack}>
    <div className={s.phaseBar} role="group" aria-label="Filter by phase">
      {arm.phases.map((p, i) => {
        const count = rows.filter(r => r.request.phase === p.name).length;
        const policy = p.name === "policy-check" && !count;
        return <button key={i} type="button" disabled={policy} aria-pressed={phase === p.name}
          onClick={() => { setPhase(phase === p.name ? "" : p.name); firstPage(); }}>
          <b>{phaseLabel(p.name, arm)}</b>
          {p.status !== "skipped" && <span>{p.startedAtMs} to {p.endedAtMs} ms</span>}
          <span>{p.status} · {policy ? "Policy page traffic is not recorded" : `${count} tagged ${count === 1 ? "row" : "rows"}`}</span>
        </button>;
      })}
    </div>
    {arm.phases.filter(p => p.status !== "completed" && p.reason).map((p, i) =>
      <div key={i} className={s.muted}>{phaseLabel(p.name, arm)} · {label(formatProbeReasonV3(p.reason) || p.status)}</div>)}
    {rows.some(r => r.timing) && <div className={s.notice}>
      The scanner sampled the clock after consent activation at {arm.consent.interaction.clickedAtMs} ms.
      Request timing is approximate and cannot establish what caused a request.</div>}
    <div className={s.filters}>
      <label>Find a request
        <input ref={search} type="search" value={query} autoComplete="off" spellCheck={false} autoCapitalize="off" maxLength={512}
          placeholder="Host, script, service or path" onChange={e => { setQuery(e.target.value); firstPage(); }} />
      </label>
      <label>Show
        <select value={filter} onChange={e => { setFilter(e.target.value as InspectionFilter); firstPage(); }}>
          {FILTERS.filter(f => !f.endsWith("click sample") || rows.some(r => r.timing))
            .map(f => <option key={f}>{f}</option>)}
        </select>
      </label>
      <button type="button" onClick={clear}>Reset filters</button>
    </div>
    {host !== undefined && <div>Destination · <bdi>{label(host)}</bdi></div>}
    <div className={s.legend}>
      <b role="status">{matches.length} of {rows.length} request rows</b>
      <span><i /> Same site</span><span className={s.third}><i /> Third party, including redirects</span>
    </div>
    <div className={s.muted}>Rows include attempts and local responses. Numbering follows the file.
      Delivery requires separate evidence.</div>
    <details className={s.muted}>
      <summary>How to read the timeline</summary>
      Select a phase to filter by its recorded label. Phase times use the visit clock.
      The bars use Chromium request times from 0 to {limit} ms. The clocks can start at different points.
      A point marks a short, zero or unknown duration. A redirect chain occupies one row.
    </details>
    {active ? <div className={s.split}>
      <div>
        <div className={s.list} role="group" aria-label="Requests by start time">
          {list.map(row => {
            const { request: r } = row;
            return <button key={row.index} type="button" className={row.thirdParty ? s.third : ""}
              ref={row === active ? current : null} aria-pressed={row === active}
              onClick={() => {
                setSelected(row.index);
                if (window.matchMedia("(max-width: 840px)").matches) details.current?.focus();
              }}>
              <span className={s.rowMeta}>
                <b>#{row.index + 1}</b> {r.startedAtMs} ms <span>{phaseLabel(r.phase, arm)}</span>
              </span>
              <span className={s.name} dir="ltr">{label(r.domain)}</span>
              <span className={s.rowMeta}>{row.result} {r.status || ""} · {label(r.resourceType)}
                {r.redirectChain.length > 0 && " · Redirect"}
                {row.thirdParty && " · Third party"}</span>
              <span className={s.time} aria-hidden="true"><i style={{
                left: Math.min(99, 100 * r.startedAtMs / limit) + "%",
                width: 100 * (r.durationMs ?? 0) / limit + "%"
              }} /></span>
            </button>;
          })}
        </div>
        <div className={s.pager}>
          <button type="button" aria-disabled={!page}
            onClick={() => { if (page) { setPage(page - 1); setSelected(undefined); } }}>Previous</button>
          <span>{start + 1} to {start + list.length} of {matches.length}</span>
          <button type="button" aria-disabled={atEnd}
            onClick={() => { if (!atEnd) { setPage(page + 1); setSelected(undefined); } }}>Next</button>
        </div>
      </div>
      <div ref={details} tabIndex={0} role="region" aria-label="Request details" className={s.detail}>
        <button className={s.back} type="button" onClick={() => current.current?.focus()}>↑ Back to requests</button>
        <Details arm={arm} key={active.index} row={active} search={text => {
          clear();
          setQuery(text);
          search.current?.focus();
        }} />
      </div>
    </div> : <p>{rows.length ? "No matching rows. Reset the filters to see this visit." : "No request rows available for this visit."}</p>}
    <div className={s.actions}>
      <button type="button" disabled={!matches.length} onClick={() => downloadNotes(arm, visit, matches)}>Export filtered notes</button>
      <span className={s.muted}>All matching positions, phases and outcomes. Excludes addresses, names, search text and header values.</span>
    </div>
  </div>;
}
