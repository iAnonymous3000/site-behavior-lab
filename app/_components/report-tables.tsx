"use client";
import { VisitSectionHeading, useEvidenceIds, usePrintVisit } from "./print-mode";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, Database, Fingerprint, Radar } from "lucide-react";
import { requestMatchesSignalFilter, requestMatchesTextFilter, requestProvenanceSummary, shieldsRowScope } from "@/lib/request-log-filters";
import { visitPhaseLabel } from "@/lib/report-phase-evidence";
import { displayHost, displayPublicUrl, hostMatchesQuery, plural } from "@/lib/text-format";
import { detectionEvidenceForRun, detectionLabel, isSingleSignalWebglDetection, pixelEventLabel, pixelFieldLabel } from "@/lib/report-insights";
import { isReviewedCookieName, isReviewedStorageKey } from "@/lib/public-name-policy";
import { PRINT_ROW_CAPS } from "@/lib/print-row-caps";
import { usePrintComplete } from "./print-mode";
import { listOverflowCopy, tableCoverage } from "@/lib/report-table-copy";
import { CLAIM_ROWS_SHOWN } from "@/lib/claim-rows-link";
import { buildDomainEvidenceTable, visitTimeScale } from "@/lib/domain-evidence-table";
import {
  groupCookiesByDomain,
  groupStorageByArea,
  recordsCovered
} from "@/lib/report-evidence-grouping";
import {
  groupReportWarnings,
  reportWarningCount,
  type ComparisonRunLabels
} from "@/lib/report-warnings";
import {
  identifiedHostCatalogMatchLabel,
  type IdentifiedHostFact,
  type RunFacts
} from "@/lib/report-facts";
import {
  buildEvidenceHash,
  FINDING_REQUEST_FILTERS,
  evidenceTargetForPrintedVisit,
  parseEvidenceHash,
  printedFilterLine,
  printedRequestRef,
  retainedRowPositions,
  type EvidenceAttributionPair,
  type EvidenceRequestSignal,
  type EvidenceSection,
  type EvidenceTarget
} from "@/lib/report-evidence-navigation";
import {
  attributionDestinationByHost,
  requestMatchesAttributionPair
} from "@/lib/request-attribution-map";
import type {
  CookieRecord,
  DomainSummary,
  FingerprintDetectionSummary,
  FingerprintEventSummary,
  NetworkRequestRecord,
  PixelEventSummary,
  StorageRecord
} from "@/lib/types";
import type { PhaseSpan } from "@/lib/scan-report-v2";

/**
 * The report's measurement caveats, as one structured block.
 *
 * This was a flat list of full-width caution banners. On a comparison that is
 * around sixteen of them in a row, and most are the same sentence twice, once
 * per visit, because the report-level list prefixes each entry with the visit
 * that recorded it. Sixteen identical-looking alarms is a wall a reader skips,
 * which is the exact opposite of what a caveat is for.
 *
 * Grouped, nothing is hidden: every distinct sentence still renders, unclicked,
 * on screen and on paper. Only the attribution moved, from a prefix repeated on
 * every line to a heading over the lines it covers. `groupReportWarnings` falls
 * back to the flat list whenever the attribution is not certain.
 */
function Warnings({
  warnings,
  runLabels
}: {
  warnings: string[];
  runLabels: ComparisonRunLabels | null;
}) {
  const groups = groupReportWarnings(warnings, runLabels);
  if (groups.length === 0) return null;
  const total = reportWarningCount(groups);

  return (
    <section className="warnings" id="measurement-limits" aria-labelledby="measurement-limits-title">
      <div className="warnings-heading">
        <AlertTriangle size={16} aria-hidden="true" />
        <h2 id="measurement-limits-title">Measurement limits</h2>
        <span className="warnings-count">
          {plural(total, "condition")} {total === 1 ? "affects" : "affect"} how this evidence reads
        </span>
      </div>
      {groups.map((group) => (
        <div className="warnings-group" key={group.scope}>
          {group.label && <p className="warnings-group-label">{group.label}</p>}
          <ul>
            {group.warnings.map((warning) => (
              <li key={warning}>{warning.replace(/https?:\/\/[^\s]+/gi, displayPublicUrl)}</li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function roleTag(
  domain: DomainSummary,
  identity: IdentifiedHostFact | undefined
) {
  if ((identity?.catalogMatches.length ?? 0) > 0) {
    return <span className="role-tag role-tracker">service</span>;
  }
  if (domain.thirdParty) return <span className="role-tag role-third">third-party</span>;
  return <span className="role-tag role-first">first-party</span>;
}

/** Aliases are separate observations from direct catalog matches. */
function AliasEvidence({ aliases }: { aliases: RunFacts["run"]["evidence"]["cnameCloaks"] | undefined }) {
  if (!aliases?.length) return null;
  return <>{aliases.map((alias, index) => (
    <small key={index} className="recorded-alias">
      DNS alias: {displayHost(alias.cname)} ({alias.tracker.confidence === "curated"
        ? `${alias.tracker.entity}, catalog match` : "filter-list match"})
    </small>
  ))}</>;
}

function DomainTable({ domains, facts }: { domains: DomainSummary[]; facts: RunFacts }) {
  const evidenceId = useEvidenceIds();
  const printComplete = usePrintComplete();
  const [query, setQuery] = useState("");
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const evidenceTarget = useEvidenceTarget("domains");
  const aliases = useMemo(() => {
    const map = new Map<string, typeof facts.run.evidence.cnameCloaks>();
    for (const alias of facts.run.evidence.cnameCloaks) {
      const host = alias.host;
      const rows = map.get(host) ?? [];
      rows.push(alias);
      map.set(host, rows);
    }
    return map;
  }, [facts.run.evidence.cnameCloaks]);
  const filtered = useMemo(
    () => domains.filter((domain) => hostMatchesQuery(domain.domain, query)),
    [domains, query]
  );
  const shown = filtered.slice(0, printComplete ? PRINT_ROW_CAPS.domains : 100);
  const filterNotice = query.trim()
    ? `This domain table is filtered and shows ${shown.length.toLocaleString("en-US")} of ${plural(domains.length, "recorded domain")}.`
    : null;

  useEffect(() => {
    if (!evidenceTarget) return;
    setQuery(evidenceTarget.query ?? "");
    if (detailsRef.current) detailsRef.current.open = true;
    revealEvidenceSection(detailsRef.current);
  }, [evidenceTarget]);

  // On screen: the evidence table's style, each row with its time strip, on
  // the visit's one time scale. The rows, the strips and the notes come from
  // the builder the report page's own table uses, under this field's filter.
  if (!printComplete) {
    const table = buildDomainEvidenceTable(facts, null, 100, (domain) => hostMatchesQuery(domain, query));
    return (
      <details id={evidenceId("domain-evidence")} ref={detailsRef} className="data-section disclosure" open>
        <summary className="section-heading">
          <VisitSectionHeading>Domain evidence</VisitSectionHeading>
          <span className="count-badge" role="status" aria-live="polite">
            {table.matched === domains.length ? plural(domains.length, "recorded domain") : `${table.matched} of ${domains.length} recorded domains`}
          </span>
          <ChevronDown className="disclosure-chevron" size={16} aria-hidden="true" />
        </summary>
        {filterNotice && <p className="print-only">{filterNotice}</p>}
        {table.notes.length > 0 && (
          <div className="ev-limits">
            {table.notes.map((note) => <p className="a-lim" key={note}>{note}</p>)}
          </div>
        )}
        <div className="section-tools disclosure-tools">
          <input
            className="filter-input"
            type="search"
            placeholder="Filter domains"
            value={query}
            aria-label="Filter domains"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="table-wrap" role="region" aria-label="Domain evidence table" tabIndex={0}>
          <table className="a-ev">
            <caption className="visually-hidden">
              {tableCoverage("domain", table.rows.length, table.matched)} Role, request count and catalog match by domain.
            </caption>
            <thead>
              <tr>
                <th scope="col">Domain</th>
                <th scope="col" className="a-num">Requests</th>
                <th scope="col">{table.whenColumn}</th>
                <th scope="col">Catalog match</th>
                <th scope="col">Role</th>
                <th scope="col">Resource types</th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => (
                <tr className={row.site ? "is-site" : undefined} key={row.recordedHost}>
                  <td className="a-h">{row.host}<AliasEvidence aliases={aliases.get(row.recordedHost)} /></td>
                  <td className="a-num" data-l="Requests">{row.requests.toLocaleString("en-US")}</td>
                  <td className="a-t" data-l={table.whenColumn}><TimeStrip ticks={row.ticks} label={row.stripLabel} /></td>
                  <td className="a-c" data-l="Catalog match">{row.catalogMatch ?? <span className="a-q">{aliases.has(row.recordedHost) ? "No direct host match" : "No catalog match"}</span>}</td>
                  <td className="a-e a-x" data-l="Role">{row.role}</td>
                  <td className="a-x" data-l="Resource types">{row.resourceTypes}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {table.matched === 0 && <p className="table-empty">{emptyDomains(query, facts)}</p>}
          {table.matched > table.rows.length && (
            <p className="row-more">Showing first {table.rows.length} of {table.matched} matching domains. Export JSON for the full list.</p>
          )}
        </div>
      </details>
    );
  }

  const paperLimits = [
    ...(filterNotice ? [filterNotice] : []),
    ...(filtered.length > 0 && facts.evidence.requests.state === "censored"
      ? ["These are retained domain rows, not a complete inventory."] : []),
    ...(filtered.length > 0 && !facts.subject.describesSubject
      ? ["These domains describe the returned document, not a verified normal page load."] : [])
  ];
  return (
    <details id={evidenceId("domain-evidence")} ref={detailsRef} className="data-section disclosure" open>
      <summary className="section-heading">
        <VisitSectionHeading>Domain evidence</VisitSectionHeading>
        <span className="count-badge" role="status">{filtered.length === domains.length ? plural(domains.length, "recorded domain") : `${filtered.length} of ${plural(domains.length, "recorded domain")}`}</span>
        <ChevronDown className="disclosure-chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="section-tools disclosure-tools">
        <input
          className="filter-input"
          type="search"
          placeholder="Filter domains"
          value={query}
          aria-label="Filter domains"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {/* Paper: what limits the table prints before its rows, and again in
          the head row every printed page of the table repeats. */}
      {paperLimits.length > 0 && (
        <div className="print-table-limits">
          {paperLimits.map((note) => <p className="a-lim" key={note}>{note}</p>)}
        </div>
      )}
      <div className="table-wrap" role="region" aria-label="Domain evidence table" tabIndex={0}>
        <table>
          {/* The wrapper's role="region" names the SCROLLPORT, not the table.
              A table with no accessible name is announced as "table" with no
              indication of what it holds, and `scope` is what lets a screen
              reader read a cell back with its column. */}
          <caption className="visually-hidden">
            {tableCoverage("domain", shown.length, filtered.length)} Role, request count and catalog match by domain.
          </caption>
          <thead>
            {paperLimits.length > 0 && (
              <tr className="print-table-limit-row"><th colSpan={5}>{paperLimits.join(" ")}</th></tr>
            )}
            <tr>
              <th scope="col">Domain</th>
              <th scope="col">Role</th>
              <th scope="col">Requests</th>
              <th scope="col">Catalog match</th>
              <th scope="col">Resource types</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((domain) => {
              const identity = facts.identity.hosts.find(
                (entry) => entry.host === domain.domain
              );
              return (
                <tr key={domain.domain}>
                  <td className="mono" data-label="Domain">{displayHost(domain.domain)}<AliasEvidence aliases={aliases.get(domain.domain)} /></td>
                  <td data-label="Role">{roleTag(domain, identity)}</td>
                  <td data-label="Requests">{domain.requests.toLocaleString("en-US")}</td>
                  <td data-label="Catalog match">
                    {identifiedHostCatalogMatchLabel(identity) ?? (
                      <span className="muted">{aliases.has(domain.domain) ? "No direct host match" : "No catalog match"}</span>
                    )}
                  </td>
                  <td data-label="Resource types">{domain.resourceTypes.join(", ")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filtered.length === 0 && <p className="table-empty">{emptyDomains(query, facts)}</p>}
        {/* The count, not a literal. On a printComplete render this cap is
            PRINT_ROW_CAPS.domains (200), so the hardcoded 100 told a reader of
            the printed exhibit that half the rows in front of them were not
            there. The request table one section down already does this. */}
        {filtered.length > shown.length && (
          <p className="row-more">Showing first {shown.length} of {filtered.length} matching domains. Export JSON for the full list.</p>
        )}
      </div>
    </details>
  );
}

/** What an empty domain table says: the filter matched nothing, or why the visit has no row. */
function emptyDomains(query: string, facts: RunFacts) {
  return query
    ? <>No recorded domains match &ldquo;{query}&rdquo;.</>
    : facts.evidence.requests.state === "unsupported"
      ? "Domain measurement was unavailable for this report."
      : facts.evidence.requests.state === "censored"
        ? "No domain rows were retained before collection stopped; this is not evidence that no requests occurred."
        : facts.subject.describesSubject
          ? "No domains were recorded in this visit."
          : "No domains were recorded for the returned document; the requested page was not established.";
}

const STRIP_WIDTH = 400;

/** A row's time strip: one tick per request start, as a fraction of the visit's time scale. */
function TimeStrip({ ticks, label }: { ticks: readonly number[]; label?: string }) {
  return (
    <svg
      className="a-strip"
      viewBox={`0 0 ${STRIP_WIDTH} 10`}
      preserveAspectRatio="none"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true, focusable: false })}
    >
      <path d={ticks.map((tick) => `M${Math.round(tick * STRIP_WIDTH * 10) / 10} 0V10`).join("")} />
    </svg>
  );
}

function RequestTable({
  requests,
  phases,
  facts
}: {
  requests: NetworkRequestRecord[];
  phases: PhaseSpan[] | null;
  facts: RunFacts;
}) {
  const evidenceId = useEvidenceIds();
  const printVisit = usePrintVisit();
  const printComplete = usePrintComplete();
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const [signalFilter, setSignalFilter] = useState<RequestSignalFilter>("all");
  const hasFingerprintRows = useMemo(
    () => requests.some(row => requestMatchesSignalFilter(row, "fingerprinting")), [requests]
  );
  const [statusFilter, setStatusFilter] = useState<RequestStatusFilter>("all");
  const [resourceFilter, setResourceFilter] = useState("all");
  // The recorded host a change list's link matched exactly. Only the link,
  // typing and Clear filters set it: like the other filters, it stays through
  // a switch to the other visit.
  const [exactHost, setExactHost] = useState<string | null>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const evidenceTarget = useEvidenceTarget("requests");
  /**
   * An attribution drill-down selects the rows one drawn edge was summed from.
   *
   * Structural, never a text needle: the free-text filter below ORs one needle
   * across eight fields including the provenance text, so a needle naming a
   * destination also matches every row INITIATED by that host, and one host can
   * be both endpoints of different drawn edges. The predicate and the host
   * resolution both come from the map's own module so this table and the
   * diagram cannot disagree about which rows an edge covers.
   */
  const attributionPair = evidenceTarget?.pair ?? null;
  const destinationByHost = useMemo(
    () => attributionDestinationByHost(requests),
    [requests]
  );

  const resourceTypes = useMemo(
    () => Array.from(new Set(requests.map((request) => request.resourceType))).sort((a, b) => a.localeCompare(b)),
    [requests]
  );

  const filtered = useMemo(
    () => filterRequestLog(requests, { run: facts.run, query, signal: signalFilter, status: statusFilter, resource: resourceFilter, pair: attributionPair, exactHost }, destinationByHost),
  [
    attributionPair,
    facts.run,
    destinationByHost,
    exactHost,
    requests,
    query,
    resourceFilter,
    signalFilter,
    statusFilter
  ]);
  const timeScale = useMemo(() => visitTimeScale(facts.run), [facts.run]);
  const paperLimits = [
    ...(filtered.length > 0 && facts.evidence.requests.state === "censored"
      ? ["This log contains retained rows only; collection did not produce a complete request inventory."] : []),
    ...(filtered.length > 0 && !facts.subject.describesSubject
      ? ["These requests describe the returned document, not a verified normal page load."] : [])
  ];

  const shown = filtered.slice(0, printComplete ? PRINT_ROW_CAPS.requests : REQUEST_SCREEN_ROW_CAP);
  const positions = useMemo(() => retainedRowPositions(requests), [requests]);
  const filtersActive =
    signalFilter !== "all" ||
    statusFilter !== "all" ||
    resourceFilter !== "all" ||
    query.trim() !== "" ||
    attributionPair !== null;
  function resetFilters() {
    setQuery("");
    setExactHost(null);
    setSignalFilter("all");
    setStatusFilter("all");
    setResourceFilter("all");
    // The attribution pair lives in the fragment, not in local state, so
    // clearing the controls without clearing it would leave a filter the reader
    // can see the effect of and cannot switch off.
    if (attributionPair && typeof window !== "undefined") {
      window.location.hash = "#evidence=requests";
    } else {
      detailsRef.current?.querySelector("summary")?.focus({ preventScroll: true });
    }
  }
  useEffect(() => {
    if (!evidenceTarget) return;
    setQuery(evidenceTarget.exactHost && evidenceTarget.query ? displayHost(evidenceTarget.query) : evidenceTarget.query ?? "");
    setExactHost(evidenceTarget.exactHost ? evidenceTarget.query ?? null : null);
    setSignalFilter(evidenceTarget.signal ?? "all");
    setStatusFilter("all");
    setResourceFilter("all");
    setOpened(true);
    if (detailsRef.current) detailsRef.current.open = true;
    revealEvidenceSection(detailsRef.current);
  }, [evidenceTarget]);
  // v2 evidence rows are phase-tagged; the column renders only when at least
  // one row carries a phase, so v1 tables stay unchanged.
  const hasPhases = useMemo(() => requests.some((request) => typeof (request as { phaseId?: unknown }).phaseId === "number"), [requests]);
  const phaseLabels = useMemo(
    () => new Map((phases ?? []).map((phase) => [phase.phaseId, visitPhaseLabel(phase.kind)])),
    [phases]
  );

  return (
    <details
      id={evidenceId("request-evidence")}
      ref={detailsRef}
      className="data-section disclosure"
      // onToggle never fires for an element that mounts already open, so the
      // body gate below must test printComplete too. The attribute alone would
      // print an open disclosure with nothing inside it.
      open={printComplete || undefined}
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="section-heading">
        <VisitSectionHeading>Request log</VisitSectionHeading>
        <span className="count-badge" role="status" aria-live="polite">
          {filtered.length === requests.length
            ? plural(requests.length, "recorded request")
            : `${filtered.length} of ${requests.length} recorded`}
        </span>
        <ChevronDown className="disclosure-chevron" size={16} aria-hidden="true" />
      </summary>
      {printComplete || opened ? (
        <>
        {signalFilter === "shields-blocked" && <ShieldsRowScope facts={facts} />}
      {printComplete ? (
      <>
      <p className="muted privacy-filter-note">
        In hosts and URLs, * and … mark details hidden for privacy.
      </p>
      {/* Paper: what limits the log prints before its rows, and again in the
          head row every printed page of the log repeats. */}
      {paperLimits.length > 0 && (
        <div className="print-table-limits">
          {paperLimits.map((note) => <p className="a-lim" key={note}>{note}</p>)}
        </div>
      )}
      </>
      ) : (
      /* On screen the log's limits stand beside its heading. */
      <div className="ev-limits">
        <p className="a-lim privacy-filter-note">
          In hosts and URLs, * and … mark details hidden for privacy.
        </p>
        {shown.length > 0 && facts.evidence.requests.state === "censored" && (
          <p className="a-lim">This log contains retained rows only; collection did not produce a complete request inventory.</p>
        )}
        {shown.length > 0 && !facts.subject.describesSubject && (
          <p className="a-lim">These requests describe the returned document, not a verified normal page load.</p>
        )}
      </div>
      )}
      <div className="section-tools disclosure-tools request-log-tools">
        <div className="request-filter-chips" role="group" aria-label="Request signal filters">
          {REQUEST_SIGNAL_FILTERS.filter(filter =>
            filter.value !== "fingerprinting" || signalFilter === filter.value || hasFingerprintRows
          ).map((filter) => (
            <button
              key={filter.value}
              type="button"
              className={signalFilter === filter.value ? "secondary-button" : "ghost-button"}
              aria-pressed={signalFilter === filter.value}
              title={filter.title}
              onClick={() => setSignalFilter(filter.value)}
            >
              {filter.label}
            </button>
          ))}
        </div>
        <input
          className="filter-input"
          type="search"
          placeholder="Filter requests"
          value={query}
          aria-label="Filter requests"
          onChange={(event) => {
            setQuery(event.target.value);
            setExactHost(null);
          }}
        />
        <label>
          <span className="visually-hidden">Status</span>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.currentTarget.value as RequestStatusFilter)}>
            <option value="all">All status</option>
            <option value="ok">2xx</option>
            <option value="redirect">3xx</option>
            <option value="client-error">4xx</option>
            <option value="server-error">5xx</option>
            <option value="pending">No status</option>
          </select>
        </label>
        <label>
          <span className="visually-hidden">Resource type</span>
          <select value={resourceFilter} onChange={(event) => setResourceFilter(event.currentTarget.value)}>
            <option value="all">All types</option>
            {resourceTypes.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
            {/* The filter outlives a switch to the other visit of a
                comparison, whose requests may have no row of the chosen type.
                Without its own option the select would show "All types" over
                a table that filters every row out. */}
            {resourceFilter !== "all" && !resourceTypes.includes(resourceFilter) && (
              <option value={resourceFilter}>{resourceFilter} (none here)</option>
            )}
          </select>
        </label>
      </div>
      {Object.hasOwn(FINDING_REQUEST_FILTERS, signalFilter) && (
        <p className="attribution-active-filter">
          <span>Showing requests to {FINDING_REQUEST_FILTERS[signalFilter as keyof typeof FINDING_REQUEST_FILTERS]}.
            {signalFilter === "pixel-platforms" && " Pixel events were grouped by platform. No event was tied to a specific row."}
          </span>
          <button type="button" className="change-list-toggle" onClick={resetFilters}>Clear filters</button>
        </p>
      )}
        {/* The one filter with no control of its own. A query, a signal chip, a
            status and a resource all render their own state, so a reader can
            see they are set and unset them. An attribution pair arrives in the
            fragment from the map and had no visible presence at all, so a
            successful drill-down left the log filtered with nothing on screen
            saying so and nothing to press: the reader had to edit the URL. It
            renders whether or not rows survived, because an empty result is
            exactly when knowing why matters most.

            ABOVE THE TABLE, not after it. The drill-down link scrolls to the top
            of the log, so a label rendered below the rows arrives off-screen:
            measured at 360px it sat roughly 3,845px below the fold, which is a
            label the arriving reader cannot see and a control they cannot
            reach. Placement is the feature here, not decoration. */}
        {attributionPair && (
          <p className="attribution-active-filter">
            <span>
              Showing only the rows behind one attribution path:{" "}
              <strong>{attributionPair.actor}</strong> to{" "}
              <strong>{attributionPair.destination}</strong>.
            </span>{" "}
            <button type="button" className="change-list-toggle" onClick={resetFilters}>
              Clear filters
            </button>
          </p>
        )}
        {/* An exact host match looks like free text in the search box, so it
            is named in the same place, whether or not rows survive. */}
        {exactHost && (
          <p className="attribution-active-filter">
            <span>
              Showing only requests with this recorded host: <strong>{displayHost(exactHost)}</strong>.
            </span>{" "}
            <button type="button" className="change-list-toggle" onClick={resetFilters}>
              Clear filters
            </button>
          </p>
        )}
      {printComplete && <p className="print-row-key">Request references name this visit's retained JSON rows in order (B = baseline, V = variant, S = single). R0001 is the first request row.</p>}
      {printComplete && filtersActive && <p className="print-row-key">{printedFilterLine(shown.length, requests.length)}</p>}
      {!printComplete && filtersActive && <p className="print-only">This request log is filtered and shows {shown.length.toLocaleString("en-US")} of {plural(requests.length, "retained row")}.</p>}
      <div
        className={`table-wrap request-table${hasPhases ? " has-phase-column" : ""}`}
        role="region"
        aria-label="Request log table"
        tabIndex={0}
      >
        <table className={printComplete ? undefined : "a-ev a-log"}>
          <caption className="visually-hidden">
            {tableCoverage("request", shown.length, filtered.length)} Request time, status, resource type, domain and recorded provenance.
          </caption>
          <RequestLogRows rows={shown} positions={positions} hasPhases={hasPhases} phaseLabels={phaseLabels}
            printVisit={printVisit} printComplete={printComplete} timeScale={timeScale}
            limitRow={printComplete ? paperLimits : []} />
        </table>
        {shown.length === 0 && (
          <p className="table-empty">
            {filtersActive
              ? "No requests in this visit match the current filters (filters stay applied when you switch visits)."
              : facts.evidence.requests.state === "unsupported"
                ? "Request measurement was unavailable for this report."
                : facts.evidence.requests.state === "censored"
                  ? "No request rows were retained before collection stopped; this is not evidence that no requests occurred."
                  : facts.subject.describesSubject
                    ? "No requests were recorded in this visit."
                    : "No requests were recorded for the returned document; the requested page was not established."}
            {filtersActive && (
              <>
                {" "}
                <button type="button" className="change-list-toggle" onClick={resetFilters}>
                  Clear filters
                </button>
              </>
            )}
          </p>
        )}
        {filtered.length > shown.length && (
          <p className="row-more">
            Showing first {shown.length} of {filtered.length} matching requests. Export JSON for the full log.
          </p>
        )}
      </div>
        </>
      ) : (
        <p className="muted disclosure-lazy-note">
          Open the request log to render its bounded first {REQUEST_SCREEN_ROW_CAP} rows and filters.
        </p>
      )}
    </details>
  );
}

/**
 * The request log's column heads and rows. The log renders them, and so do a
 * finding's rows under its claim (ClaimRows), so both show one row one way.
 */
function RequestLogRows({ rows, positions, hasPhases, phaseLabels, printVisit, printComplete, timeScale, limitRow = [] }: {
  rows: readonly NetworkRequestRecord[];
  /** Each row's position in the visit's whole stored log, which a printed reference names. */
  positions: ReadonlyMap<NetworkRequestRecord, number>;
  hasPhases: boolean;
  phaseLabels: ReadonlyMap<number, string>;
  printVisit: ReturnType<typeof usePrintVisit>;
  printComplete: boolean;
  timeScale: { spanMs: number; whenColumn: string };
  /** Paper only: what limits the log, repeated as the first row of the head on every printed page. */
  limitRow?: readonly string[];
}) {
  const columns = 7 + (hasPhases ? 1 : 0);
  return (
    <>
          <thead>
            <tr>
              {printComplete && <th scope="col" className="request-ref">Ref</th>}
              <th scope="col" className="time-cell">Time</th>
              {/* The domain table's strip, one tick per row, on the same time scale. */}
              {!printComplete && <th scope="col">{timeScale.whenColumn}</th>}
              {hasPhases && <th scope="col" title="The recorded visit phase this request belongs to; the phase table above shows its span">Phase</th>}
              <th scope="col">Status</th>
              <th scope="col">Type</th>
              <th scope="col">Domain</th>
              <th scope="col">Provenance</th>
              <th scope="col">URL</th>
            </tr>
            {/* After the column names: a fixed-layout table takes its column
                widths from its first row. */}
            {limitRow.length > 0 && (
              <tr className="print-table-limit-row"><th colSpan={columns}>{limitRow.join(" ")}</th></tr>
            )}
          </thead>
          <tbody>
            {/* Keyed with the index: v2 evidence rows are phase-tagged, so one
                request id can legitimately appear in several phases. */}
            {rows.map((request, index) => {
              return (
              <tr key={`${request.id}:${index}`} data-request-row className={!printComplete && !request.thirdParty ? "is-site" : undefined}>
                {/* The row's place in the stored log, not in this filtered or capped list. */}
                {printComplete && <td className="request-ref"><code>{printedRequestRef(printVisit, positions.get(request) ?? Number.NaN)}</code></td>}
                <td className="mono time-cell" data-label="Time">{request.startedAtMs.toLocaleString("en-US")}ms</td>
                {!printComplete && (
                  <td className="a-t"><TimeStrip ticks={[Math.round((request.startedAtMs / timeScale.spanMs) * 1000) / 1000]} /></td>
                )}
                {hasPhases && (
                  <td data-label="Phase">
                    {printComplete ? (requestPhaseId(request) === null ? "Not recorded" : `P${requestPhaseId(request)}`) : requestPhaseLabel(request, phaseLabels)}
                  </td>
                )}
                <td data-label="Status">
                  <StatusCell status={request.status} />
                </td>
                <td data-label="Type">{request.resourceType}</td>
                <td className={printComplete ? "mono host-cell" : "mono a-h"} data-label="Domain">
                  {/* Paper: a break opportunity after each dot, so a host too
                      long for its column breaks between labels, never inside one. */}
                  {printComplete
                    ? displayHost(request.domain).split(/(?<=\.)/).map((part, index) => (
                        <Fragment key={index}>{index > 0 && <wbr />}{part}</Fragment>
                      ))
                    : displayHost(request.domain)}
                </td>
                <td data-label="Provenance">
                  <RequestProvenanceCell request={request} />
                </td>
                <td className="url-cell mono" data-label="URL">
                  {displayPublicUrl(request.url)}
                </td>
              </tr>
              );
            })}
          </tbody>
    </>
  );
}

/**
 * A finding's rows, under its claim: the first rows the request log shows
 * under the finding's own filter, the count line the log prints under that
 * filter, and a link to the whole log. Rendered directly after the finding by
 * the renderer (report-renderer.tsx) when its evidence link is pressed.
 */
function ClaimRows({ requests, phases, facts, target }: {
  requests: NetworkRequestRecord[];
  phases: PhaseSpan[] | null;
  facts: RunFacts;
  target: EvidenceTarget;
}) {
  const printVisit = usePrintVisit();
  const filtered = filterRequestLog(
    requests,
    { run: facts.run, query: target.query ?? "", signal: target.signal ?? "all", status: "all", resource: "all", pair: target.pair ?? null },
    attributionDestinationByHost(requests)
  );
  const shown = filtered.slice(0, CLAIM_ROWS_SHOWN);
  const hasPhases = requests.some((request) => requestPhaseId(request) !== null);
  const phaseLabels = new Map((phases ?? []).map((phase) => [phase.phaseId, visitPhaseLabel(phase.kind)]));
  // The count line and the "Showing first" line are each written once, and the
  // table's hidden caption is made of the same two, so a screen reader hears
  // the numbers a sighted reader sees: these are the first rows that match
  // the finding, never every row the visit retained.
  const countLine = filtered.length === requests.length
    ? plural(requests.length, "recorded request")
    : `${filtered.length} of ${requests.length} recorded`;
  const showingLine = `Showing first ${shown.length} of ${plural(filtered.length, "matching request")}`;
  return (
    <div className="claim-rows">
      <p className="claim-rows-count">{countLine}</p>
      {target.signal === "pixel-platforms" && (
        <p className="muted">The report groups pixel events by platform. It cannot identify the row that carried an event.</p>
      )}
      {target.signal === "shields-blocked" && <ShieldsRowScope facts={facts} />}
      {shown.length > 0 && (
        <div className="table-wrap claim-rows-table" role="region" aria-label="Requests for this finding" tabIndex={0}>
          <table className="a-ev a-log">
            <caption className="visually-hidden">
              {`${showingLine} (${countLine}), each with its time, status, resource type, domain and recorded provenance.`}
            </caption>
            <RequestLogRows rows={shown} positions={retainedRowPositions(requests)} hasPhases={hasPhases} phaseLabels={phaseLabels}
              printVisit={printVisit} printComplete={false} timeScale={visitTimeScale(facts.run)} />
          </table>
        </div>
      )}
      <p className="row-more">
        {filtered.length > shown.length && <>{showingLine}.{" "}</>}
        <a href={buildEvidenceHash(target)}>Open the request log for exact timing and request details.</a>
      </p>
    </div>
  );
}

/** The request log's filters, as one value. */
type RequestLogFilter = {
  run: RunFacts["run"];
  query: string;
  signal: RequestSignalFilter;
  status: RequestStatusFilter;
  resource: string;
  pair: EvidenceAttributionPair | null;
  /** The log's alone: no finding's link sets it, so a claim's rows never pass one. */
  exactHost?: string | null;
};

/**
 * The rows of a visit's request log under a filter. The log itself and a
 * finding's rows under its claim both call this, so a claim's rows are the
 * rows the log shows under the same filter and never a second selection.
 */
function filterRequestLog(
  requests: readonly NetworkRequestRecord[],
  filter: RequestLogFilter,
  destinationByHost: ReturnType<typeof attributionDestinationByHost>
): NetworkRequestRecord[] {
  const q = filter.query.trim().toLowerCase();
  return requests.filter((request) => {
    if (filter.pair && !requestMatchesAttributionPair(request, filter.pair, destinationByHost)) return false;
    if (!requestMatchesSignalFilter(request, filter.signal, filter.run)) return false;
    if (!requestMatchesStatusFilter(request, filter.status)) return false;
    if (filter.resource !== "all" && request.resourceType !== filter.resource) return false;
    // The same predicates a findings card's Look closer view checks before
    // it offers a filtered log (lib/request-log-filters.ts).
    return requestMatchesTextFilter(request, q, filter.exactHost);
  });
}

/** The v2 evidence row's phase tag, when present (v1 rows never carry one). */
function requestPhaseId(request: NetworkRequestRecord): number | null {
  const phaseId = (request as NetworkRequestRecord & { phaseId?: unknown }).phaseId;
  return typeof phaseId === "number" ? phaseId : null;
}

/**
 * A dash glyph is not an accessible cell value: screen readers either skip it
 * or announce punctuation, so an untagged row reads as an empty cell. Name the
 * state in words instead, the way the sibling phase table already does.
 */
function requestPhaseLabel(request: NetworkRequestRecord, labels: ReadonlyMap<number, string>): string {
  const phaseId = requestPhaseId(request);
  if (phaseId === null) return "Untagged";
  const label = labels.get(phaseId);
  return label ? `P${phaseId} · ${label}` : `P${phaseId}`;
}

type RequestSignalFilter = EvidenceRequestSignal;
type RequestStatusFilter = "all" | "ok" | "redirect" | "client-error" | "server-error" | "pending";

/** Screen keeps the log light until a reader asks for it; print does not. */
const REQUEST_SCREEN_ROW_CAP = 80;

const REQUEST_SIGNAL_FILTERS: { value: RequestSignalFilter; label: string; title: string }[] = [
  { value: "all", label: "All", title: "Every recorded request row." },
  { value: "third-party", label: "Third-party", title: "Requests to any domain other than the site itself." },
  {
    value: "known-service",
    label: "Catalog matches",
    title:
      "Retained request rows to other sites whose recorded host matched a reviewed service-catalog suffix (either the full host or a parent-domain suffix). Only third-party rows are labeled, and a match does not imply a tracking-related role."
  },
  {
    value: "shields-blocked",
    label: "Matched Shields lists",
    title:
      "Requests matching the default filter lists of Brave Shields, the blocker built into the Brave browser. Matching is computed while the page loads normally; it is not a measured block."
  },
  {
    value: "fingerprinting",
    label: "Fingerprinting",
    title: "Catalog-matched request rows whose catalog entry carries a fingerprinting signal."
  },
  {
    value: "provenance",
    label: "Provenance",
    title: "Requests whose recorded provenance can be shown: the initiator, script, or injecting actor the request is attributed to."
  }
];

function requestMatchesStatusFilter(request: NetworkRequestRecord, filter: RequestStatusFilter): boolean {
  const status = request.status;
  if (filter === "pending") return status === null;
  if (status === null) return filter === "all";
  if (filter === "ok") return status >= 200 && status < 300;
  if (filter === "redirect") return status >= 300 && status < 400;
  if (filter === "client-error") return status >= 400 && status < 500;
  if (filter === "server-error") return status >= 500;
  return true;
}

function ShieldsRowScope({ facts }: { facts: RunFacts }) {
  const note = shieldsRowScope(facts.run);
  return note ? <p className="muted">{note}</p> : null;
}

function RequestProvenanceCell({ request }: { request: NetworkRequestRecord }) {
  const summary = requestProvenanceSummary(request);
  // A redacted initiator address is still evidence that a pointer existed.
  if (!summary && request.provenance?.initiatorUrl) {
    return <span className="muted">Initiator recorded, address unavailable</span>;
  }
  if (!summary) return <span className="muted">Not attributed</span>;

  return (
    <span className="provenance-cell">
      <span>{summary.primary}</span>
      {summary.secondary && <small>{summary.secondary}</small>}
    </span>
  );
}

function StatusCell({ status }: { status: number | null }) {
  if (status === null) return <span className="status-pending">n/a</span>;
  if (status >= 400) return <span className="status-bad">{status}</span>;
  return <span className="status-ok">{status}</span>;
}

function useEvidenceTarget(section: EvidenceSection): EvidenceTarget | null {
  const [target, setTarget] = useState<EvidenceTarget | null>(null);

  useEffect(() => {
    function readTarget(hash: string) {
      const parsed = parseEvidenceHash(hash);
      setTarget(parsed?.section === section ? parsed : null);
    }
    // A navigation's target is the fragment the event navigated to, not what
    // the address bar says when this listener runs. On the home page
    // ScheduledRescans listens first and, inside the same dispatch, puts a
    // retained `#watch=` management link back in the address, so reading
    // location.hash here lost every evidence link followed after a schedule
    // was created or recovered.
    const readNavigatedTarget = (event: HashChangeEvent) => readTarget(new URL(event.newURL).hash);

    // A same-hash link does not emit `hashchange`. Re-apply it when a reader
    // has adjusted the filters manually and then asks for the same evidence
    // link again.
    function readRepeatedTarget(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      const anchor = event.target.closest<HTMLAnchorElement>("a");
      const href = anchor?.getAttribute("href") ?? "";
      if (!href.startsWith("#evidence=") || anchor?.hash !== window.location.hash) return;
      readTarget(anchor.hash);
    }

    readTarget(window.location.hash);
    window.addEventListener("hashchange", readNavigatedTarget);
    document.addEventListener("click", readRepeatedTarget);
    return () => {
      window.removeEventListener("hashchange", readNavigatedTarget);
      document.removeEventListener("click", readRepeatedTarget);
    };
  }, [section]);

  // On paper both visits' logs listen for the same fragment.
  const printVisit = usePrintVisit();
  return evidenceTargetForPrintedVisit(target, printVisit);
}

function revealEvidenceSection(details: HTMLDetailsElement | null) {
  if (!details) return;
  window.requestAnimationFrame(() => {
    // The global reduced-motion rule cannot reach a scroll requested in JS, so this
    // is the one animation a vestibular-sensitive visitor would still be served.
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    details.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
    details.querySelector("summary")?.focus({ preventScroll: true });
  });
}

function TopThirdParties({ facts }: { facts: RunFacts }) {
  const domains = facts.run.evidence.domains;
  const thirdParty = domains.filter((domain) => domain.thirdParty);
  // The domain evidence is ordered by catalog match. Rank the filtered copy only.
  const top = thirdParty.sort((a, b) => b.requests - a.requests).slice(0, 8);
  if (top.length === 0) {
    if (facts.evidence.requests.state === "unsupported") {
      return <p className="muted">Request evidence was not captured by this producer.</p>;
    }
    if (facts.evidence.requests.state === "censored") {
      return <p className="muted">No third-party hosts were retained before request capture stopped; absence is unproven.</p>;
    }
    if (!facts.subject.describesSubject) {
      return <p className="muted">No third-party hosts were observed on the returned document; this does not describe the site&apos;s normal page.</p>;
    }
    return <p className="muted">No third-party hosts observed in this scan.</p>;
  }

  return (
    <div className="domain-stack">
      {top.map((domain) => {
        const identity = facts.identity.hosts.find((entry) => entry.host === domain.domain);
        // A framework-endpoint namer (a shared IAB TCF host) names the standard,
        // not the operator that ran it, so it must not render as "operator
        // identified"; the platform behind such a host stays unnamed.
        const operatorNames = Array.from(
          new Set(
            (identity?.namers ?? [])
              .filter((namer) => namer.kind !== "framework-endpoint")
              .map((namer) => namer.name)
          )
        );
        const frameworkNames = Array.from(
          new Set(
            (identity?.namers ?? [])
              .filter((namer) => namer.kind === "framework-endpoint")
              .map((namer) => namer.name)
          )
        );
        const catalogMatch = identifiedHostCatalogMatchLabel(identity);
        return (
          <div className="domain-chip" key={domain.domain}>
            <div className="chip-main">
              <strong>{displayHost(domain.domain)}</strong>
              <span className="chip-sub">
                {catalogMatch
                  ? catalogMatch
                  : operatorNames.length > 0
                    ? `${operatorNames.join(", ")} · operator identified; no tracking-service classification`
                    : frameworkNames.length > 0
                      ? `${frameworkNames.join(", ")} · shared consent framework endpoint; operator not identified`
                      : "operator unidentified"}
              </span>
            </div>
            <span className="count-pill">{domain.requests.toLocaleString("en-US")}</span>
          </div>
        );
      })}
      <ListOverflowNote total={thirdParty.length} shown={top.length} where="the domain table" />
      {facts.evidence.requests.state === "censored" && (
        <p className="muted">Only retained request evidence is listed; additional hosts may be missing.</p>
      )}
      {!facts.subject.describesSubject && (
        <p className="muted">These hosts belong to the returned error or interstitial document, not a verified normal page load.</p>
      )}
    </div>
  );
}

// Shared "+N more" footer so truncated sidebar lists never look complete.
function ListOverflowNote({ total, shown, where, className = "muted" }: { total: number; shown: number; where?: string; className?: string }) {
  const copy = listOverflowCopy(total, shown, where);
  if (!copy) return null;
  return (
    <p className={`${className} list-overflow-note`}>
      {copy}
    </p>
  );
}

function CookieList({ cookies, facts }: { cookies: CookieRecord[]; facts: RunFacts }) {
  const printComplete = usePrintComplete();
  const state = facts.evidence.cookies.state;
  if (state === "unsupported") {
    return <p className="muted">Cookie evidence was not captured; this PageGraph import does not support it.</p>;
  }
  if (cookies.length === 0) {
    if (state === "censored") {
      return <p className="muted">The cookie snapshot was incomplete; no cookie rows were retained, so absence is unproven.</p>;
    }
    if (!facts.subject.describesSubject) {
      return <p className="muted">No cookies were visible on the returned document; this does not describe the site&apos;s normal page.</p>;
    }
    return <p className="muted">No cookies were visible to the scan context.</p>;
  }

  // Grouped by setting domain, because the field these rows used to LEAD with
  // is the one redaction blanks. A real report spent the whole rail on twelve
  // rows of "Cookie N · name hidden for privacy" and then disclosed that 259
  // further records were not shown at all. The same twelve rows now cover every
  // record on the busiest domains, and the reader can see which third parties
  // set how many, and whether they persist.
  const groups = groupCookiesByDomain(cookies);
  const shownGroups = Math.min(groups.length, printComplete ? PRINT_ROW_CAPS.cookies : 12);
  // The overflow disclosure counts records, not domains.
  const shown = recordsCovered(groups, shownGroups);
  const hiddenNames = cookies.filter((cookie) => !isReviewedCookieName(cookie.name)).length;
  // What limits the list: beside the heading on screen, after the rows on paper.
  const note = printComplete ? "muted" : "a-lim";
  const notes = (
    <>
      {hiddenNames > 0 && (
        <p className={`${note} privacy-filter-note`}>
          {plural(hiddenNames, "cookie name")} hidden because unreviewed names can contain identifiers. Cookie values are never recorded.
        </p>
      )}
      <ListOverflowNote className={note} total={cookies.length} shown={shown} />
      {state === "censored" && <p className={note}>Cookie snapshot incomplete; these are retained rows, not a complete final state.</p>}
      {!facts.subject.describesSubject && (
        <p className={note}>These cookies describe the returned document, not a verified normal page load.</p>
      )}
    </>
  );
  return (
    <>
      {!printComplete && <div className="ev-limits">{notes}</div>}
      <div className="evidence-group-list">
      {groups.slice(0, shownGroups).map((group) => (
        <div className="evidence-group" key={group.domain}>
          <div className="evidence-group-top">
            {group.thirdParty ? (
              <AlertTriangle className="ico-third" size={14} aria-hidden="true" />
            ) : (
              <CheckCircle2 className="ico-first" size={14} aria-hidden="true" />
            )}
            <span className="evidence-group-name">{displayHost(group.domain)}</span>
            <span className="evidence-group-count">{group.count.toLocaleString("en-US")}</span>
          </div>
          <p className="evidence-group-facts">
            {group.thirdParty ? "third-party" : "first-party"}
            {group.persistent > 0 && ` · ${group.persistent.toLocaleString("en-US")} persistent`}
            {group.session > 0 && ` · ${group.session.toLocaleString("en-US")} session`}
          </p>
          {/* A publishable name is stronger evidence than a count, so the names
              redaction does allow are still shown rather than folded away. */}
          {group.namedCookies.length > 0 && (
            <p className="evidence-group-names">{group.namedCookies.join(", ")}</p>
          )}
        </div>
      ))}
      {printComplete && notes}
      </div>
    </>
  );
}

function StorageList({ storage, facts }: { storage: StorageRecord[]; facts: RunFacts }) {
  const printComplete = usePrintComplete();
  const state = facts.evidence.storage.state;
  if (state === "unsupported") {
    return <p className="muted">Storage evidence was not captured; this PageGraph import does not support it.</p>;
  }
  if (storage.length === 0) {
    if (state === "censored") {
      return <p className="muted">The storage snapshot was incomplete; no keys were retained, so absence is unproven.</p>;
    }
    if (!facts.subject.describesSubject) {
      return <p className="muted">No storage keys were observed on the returned document; this does not describe the site&apos;s normal page.</p>;
    }
    return <p className="muted">No local or session storage keys observed on the final page.</p>;
  }

  // Same reasoning as the cookie list: the key is the redacted field, so twelve
  // rows of "Storage key N · name hidden for privacy" spent the rail on the one
  // thing it could not say. The area, the count and the recorded size survive
  // redaction, so those lead.
  const groups = groupStorageByArea(storage);
  const shownGroups = Math.min(groups.length, printComplete ? PRINT_ROW_CAPS.storage : 12);
  const shown = recordsCovered(groups, shownGroups);
  const hiddenKeys = storage.filter((item) => !isReviewedStorageKey(item.key)).length;
  // What limits the list: beside the heading on screen, after the rows on paper.
  const note = printComplete ? "muted" : "a-lim";
  const notes = (
    <>
      {hiddenKeys > 0 && (
        <p className={`${note} privacy-filter-note`}>
          {plural(hiddenKeys, "storage key")} hidden because unreviewed keys can contain identifiers. Values are not stored; only byte counts are kept.
        </p>
      )}
      <ListOverflowNote className={note} total={storage.length} shown={shown} />
      {state === "censored" && <p className={note}>Storage snapshot incomplete; these are retained keys, not a complete final state.</p>}
      {!facts.subject.describesSubject && (
        <p className={note}>These keys describe the returned document, not a verified normal page load.</p>
      )}
    </>
  );
  return (
    <>
      {!printComplete && <div className="ev-limits">{notes}</div>}
      <div className="evidence-group-list">
      {groups.slice(0, shownGroups).map((group) => (
        <div className="evidence-group" key={group.area}>
          <div className="evidence-group-top">
            <Database className="ico-neutral" size={14} aria-hidden="true" />
            <span className="evidence-group-name">{group.area}</span>
            <span className="evidence-group-count">{group.count.toLocaleString("en-US")}</span>
          </div>
          <p className="evidence-group-facts">
            {plural(group.count, "key")} · {plural(group.valueBytes, "byte")} recorded
          </p>
          {group.namedKeys.length > 0 && (
            <p className="evidence-group-names">{group.namedKeys.join(", ")}</p>
          )}
        </div>
      ))}
      {printComplete && notes}
      </div>
    </>
  );
}

function FingerprintList({
  events,
  detections,
  facts
}: {
  events: FingerprintEventSummary[];
  detections: FingerprintDetectionSummary[];
  facts: RunFacts;
}) {
  const printComplete = usePrintComplete();
  const apiState = facts.evidence.fingerprinting.state;
  const detectorIncomplete = facts.claims["fingerprint-apis"].blockers.includes("detector-incomplete");
  const behaviorEvidenceIncomplete = facts.claims["session-recording-input-monitoring"].blockers.some(
    (blocker) => blocker !== "subject-not-established"
  );
  if (apiState === "unsupported" && detectorIncomplete) {
    return <p className="muted">Browser-behavior evidence was not captured; this PageGraph import does not support it.</p>;
  }
  if (events.length === 0 && detections.length === 0) {
    if (apiState === "censored" || detectorIncomplete) {
      return <p className="muted">No browser-behavior signals were retained, but collection or detector work was incomplete; absence is unproven.</p>;
    }
    if (behaviorEvidenceIncomplete) {
      return <p className="muted">No instrumented API event records were retained. Heuristic and listener evidence is unavailable or incomplete; their absence is unproven.</p>;
    }
    if (!facts.subject.describesSubject) {
      return <p className="muted">No instrumented browser-behavior signals appeared on the returned document; this does not describe the site&apos;s normal page.</p>;
    }
    return <p className="muted">No instrumented high-entropy API or interaction listener signals were observed.</p>;
  }

  // What limits the list: beside the heading on screen, after the rows on paper.
  const note = printComplete ? "muted" : "a-lim";
  const notes = (
    <>
      {(apiState === "censored" || detectorIncomplete) && (
        <p className={note}>Only retained browser-behavior evidence is shown; collection or detector work was incomplete.</p>
      )}
      {behaviorEvidenceIncomplete && (
        <p className={note}>Heuristic and listener evidence is unavailable or incomplete; only retained observations are shown.</p>
      )}
      {!facts.subject.describesSubject && (
        <p className={note}>These signals describe the returned document, not a verified normal page load.</p>
      )}
    </>
  );
  return (
    <>
      {!printComplete && <div className="ev-limits">{notes}</div>}
      <div className="compact-list">
      {detections.map((detection) => (
        <div key={detection.kind}>
          <Fingerprint
            className={
              detection.kind === "session-recording" ||
              detection.kind === "input-monitoring" ||
              isSingleSignalWebglDetection(detection)
                ? "ico-neutral"
                : "ico-warn"
            }
            size={14}
            aria-hidden="true"
          />
          <span>
            {detectionLabel(detection)}
            <small>{detectionEvidenceForRun(facts.run.evidence, detection, facts.run.detectors)}</small>
          </span>
        </div>
      ))}
      {/* One API can appear once per phase on v2 runs; the index keeps keys unique. */}
      {events.map((event, index) => (
        <div key={`${event.api}:${index}`}>
          <Fingerprint className="ico-neutral" size={14} aria-hidden="true" />
          <span>
            {event.api}
            <small>{plural(event.count, "call")}</small>
          </span>
        </div>
      ))}
      {printComplete && notes}
      </div>
    </>
  );
}

function PixelEventsList({ pixels, facts, corrected = false }: { pixels: PixelEventSummary[]; facts: RunFacts; corrected?: boolean }) {
  const printComplete = usePrintComplete();
  const evidenceIncomplete = facts.claims["pixel-events"].blockers.some(
    (blocker) => blocker !== "subject-not-established"
  );
  if (pixels.length === 0) {
    return (
      <p className="muted">
        {facts.claims["pixel-events"].blockers.includes("evidence-unrecorded")
          ? "This legacy report did not record pixel evidence; an empty display is not an absence finding."
          : evidenceIncomplete
          ? "No advertising-pixel events were retained; collection or decoding was incomplete, so this is not an absence finding."
          : facts.subject.describesSubject
            ? "No advertising-pixel events were decoded in this visit."
            : "No advertising-pixel events were decoded in the returned document; the requested page was not established."}
      </p>
    );
  }

  // What limits the list: beside the heading on screen, after the rows on paper.
  const note = printComplete ? "muted" : "a-lim";
  const notes = (
    <>
      {evidenceIncomplete && (
        <p className={note}>Only retained pixel evidence is shown; collection or decoding was incomplete.</p>
      )}
      {!facts.subject.describesSubject && (
        <p className={note}>These events describe the returned document, not a verified normal page load.</p>
      )}
    </>
  );
  return (
    <>
      {!printComplete && <div className="ev-limits">{notes}</div>}
      <div className="compact-list">
      {pixels.map((pixel) => {
        const events = pixel.events.length > 0
          ? pixel.events.map((event) => pixelEventLabel(pixel.platform, event, corrected)).join(", ")
          : "no named event retained";
        const identifiers =
          pixel.advancedMatching.length > 0
            ? ` · identifiers: ${pixel.advancedMatching.map(pixelFieldLabel).join(", ")}`
            : "";
        return (
          <div key={pixel.platform}>
            <Radar className={pixel.advancedMatching.length > 0 ? "ico-warn" : "ico-neutral"} size={14} aria-hidden="true" />
            <span>
              {pixel.product}
              <small>
                {events}
                {identifiers} · {pixel.requests} {pixel.requests === 1 ? "request" : "requests"}
              </small>
            </span>
          </div>
        );
      })}
      {printComplete && notes}
      </div>
    </>
  );
}

export { ClaimRows, CookieList, DomainTable, FingerprintList, PixelEventsList, RequestTable, StorageList, TopThirdParties, Warnings };
