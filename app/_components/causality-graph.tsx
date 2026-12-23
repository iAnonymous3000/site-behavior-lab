"use client";
import { VisitSectionHeading, useEvidenceIds, usePrintComplete } from "./print-mode";

import { useId, useMemo, useState } from "react";
import {
  buildEvidenceHash,
  type EvidenceArm
} from "@/lib/report-evidence-navigation";
import {
  DEDICATED_WORKER_ATTRIBUTION_SENTENCE,
  attributionSourceIsSite,
  buildRequestAttributionMap,
  type AttributionActorRole,
  type AttributionMapEdge
} from "@/lib/request-attribution-map";
import type { EvidenceState } from "@/lib/report-facts";
import type { RunView } from "@/lib/scan-report-views";
import { figureMarks } from "@/lib/request-figure";
import { plural } from "@/lib/text-format";

/** The phrase the request log already prints for that field, so both surfaces read alike. */
function actorPhrase(role: AttributionActorRole): string {
  if (role === "script") return "script";
  if (role === "initiator") return "initiated by";
  if (role === "injector") return "injected by";
  return "attributed to";
}

/** The same fields in the label form the node detail line needs. */
function actorRoleLabel(role: AttributionActorRole): string {
  if (role === "script") return "recorded script";
  if (role === "initiator") return "recorded initiator";
  if (role === "injector") return "recorded injector";
  return "recorded actor";
}

function truncateMiddle(value: string, max = 30): string {
  if (value.length <= max) return value;
  const keep = Math.floor((max - 1) / 2);
  return `${value.slice(0, keep)}…${value.slice(value.length - keep)}`;
}

/** One drawn edge's identity. Not a display string: see the module note on why
 * a single endpoint cannot name an edge. */
function edgeKey(edge: Pick<AttributionMapEdge, "source" | "dest">): string {
  return `${edge.source}\u001f${edge.dest}`;
}

function CausalityGraph({
  run,
  requestEvidenceState,
  arm
}: {
  run: RunView;
  /** Canonical family state from buildRunFacts; never inferred in this component. */
  requestEvidenceState: EvidenceState;
  /** Which arm the drill-down should open, on a comparison report. */
  arm?: EvidenceArm;
}) {
  /**
   * SELECTION LIVES HERE, AND THE SVG IS NOT THE CONTROL SURFACE.
   *
   * The diagram stays `aria-hidden` and presentation-only. The authoritative
   * interactive layer is the list of native buttons below it: that is what a
   * keyboard reaches, what a screen reader announces, and what carries the
   * accessible name of each relationship. Clicking a path or a node sets the
   * same state the buttons set, so pointer and keyboard drive one selection
   * rather than two, and nothing is reachable by mouse that is unreachable
   * otherwise.
   */
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const model = useMemo(
    () =>
      buildRequestAttributionMap({
        requests: run.evidence.requests,
        totalRequests: run.counts.totalRequests,
        thirdPartyRequests: run.counts.thirdPartyRequests,
        automation: run.conditions.automation,
        evidenceState: requestEvidenceState
      }),
    [requestEvidenceState, run]
  );
  const evidenceId = useEvidenceIds();
  const printComplete = usePrintComplete();
  const headingId = useId();
  const scrollDescriptionId = useId();
  if (!model) return null;
  if (model.kind === "unreconciled") {
    // Say the section was withheld and why. A silently missing map is
    // indistinguishable from a visit where nothing was attributed.
    return (
      <section className="data-section causal-graph-card" id={evidenceId("causal-map")} aria-labelledby={headingId}>
        <div className="section-heading">
          <VisitSectionHeading id={headingId}>{printComplete ? "Request attribution map" : "Request attribution"}</VisitSectionHeading>
          <span className="muted">Withheld because its retained rows do not reconcile with the report totals.</span>
        </div>
        <p className="attribution-map-empty">
          {/* The owner approved the screen's wording for these three
              sentences (the report page and the homepage result); paper keeps
              its own, as it still draws the map. */}
          {printComplete ? "This map was not drawn" : "These relationships are not shown"}: {model.reason}. Counts that disagree with the rest of
          the report cannot be published as a map, so the section is withheld rather
          than shown with a denominator the request log contradicts.
        </p>
      </section>
    );
  }

  const { coverage, destinations, edges, instrumented, sources, totalEdges } = model;
  if (!instrumented && !run.evidence.requests.some(request => request.provenance != null)) {
    return (
      <section className="data-section causal-graph-card" id={evidenceId("causal-map")} aria-labelledby={headingId}>
        <div className="section-heading">
          <VisitSectionHeading id={headingId}>{printComplete ? "Request attribution map" : "Request attribution"}</VisitSectionHeading>
        </div>
        <p className="attribution-map-empty">
          This report contains no recorded initiators. It cannot show which scripts or documents started these requests.
        </p>
      </section>
    );
  }
  const selectedEdge = edges.find((edge) => edgeKey(edge) === selectedKey) ?? null;
  const selecting = selectedEdge !== null;
  const relatedToSelection = (source: string, dest: string) =>
    selectedEdge !== null &&
    (selectedEdge.source === source || selectedEdge.dest === dest);

  const colW = 250;
  const gap = 150;
  const nodeH = 44;
  const rowH = 58;
  const padY = 18;
  const width = colW * 2 + gap;
  const rows = Math.max(sources.length, destinations.length);
  const height = padY * 2 + rows * rowH - (rowH - nodeH);
  const rightX = colW + gap;
  const maxReq = Math.max(1, ...edges.map((edge) => edge.requests));

  const columnY = (count: number, index: number) => {
    const columnHeight = count * rowH - (rowH - nodeH);
    const offset = (height - columnHeight) / 2;
    return offset + index * rowH + nodeH / 2;
  };
  const sourceIndex = new Map(sources.map((source, index) => [source.domain, index]));
  const destIndex = new Map(destinations.map((dest, index) => [dest.label, index]));

  return (
    <section
      className="data-section causal-graph-card"
      id={evidenceId("causal-map")}
    >
      <div className="section-heading">
        <VisitSectionHeading id={headingId}>{printComplete ? "Request attribution map" : "Request attribution"}</VisitSectionHeading>
        <span className="muted">
          {instrumented
            ? "Which recorded actor each third-party request is attributed to, from the supplied PageGraph provenance. Asterisks mark subdomain labels hidden for privacy."
            : `Which actor each third-party request is attributed to, from the initiator the browser reported. Attribution, not causation: an initiator may itself have been told what to fetch, a script that wraps fetch or XHR is credited with the requests it relays, and a script can choose the name it is credited under. ${DEDICATED_WORKER_ATTRIBUTION_SENTENCE} Asterisks mark subdomain labels hidden for privacy.`}
        </span>
      </div>
      <dl className="attribution-coverage" aria-label="Request attribution coverage">
        <div>
          <dt>Attributed requests</dt>
          <dd>{coverage.attributedValue}</dd>
        </div>
        <div>
          <dt>Not attributable</dt>
          <dd>{coverage.notAttributableValue}</dd>
        </div>
        <div>
          <dt>Third-party requests</dt>
          <dd>{coverage.thirdPartyValue}</dd>
        </div>
      </dl>
      {coverage.notAttributableRequests > 0 && (
        <p className="attribution-coverage-note">
          No unique actor could be assigned to{" "}
          {coverage.notAttributableValue} of these requests.{" "}
          {instrumented
            ? "The recorded actor may be a parser, element or script without a web address. The same request URL may also name different actors."
            : "That includes requests for which the browser reported no usable initiator, repeated URLs seen with conflicting initiators, and URLs requested more times than the scan received an initiator for them, such as one a dedicated worker also requested."}{" "}
          This report does not distinguish those causes, so they are counted together
          rather than {printComplete ? "drawn" : "listed"}.
        </p>
      )}
      <p className={`attribution-coverage-note${coverage.lowerBound ? " is-lower-bound" : ""}`}>
        {coverage.summary}
      </p>
      {edges.length > 0 && !printComplete ? (
        /* On screen: one block per recorded actor, and beside it one line per
           destination with one mark per request. Each line is the control
           that selects that relationship; the selected detail and the way to
           its rows open under the actor's block. Paper keeps the drawing. */
        <>
          <div className="attribution-groups">
            {sources.map((source) => {
              const own = edges.filter((edge) => edge.source === source.domain);
              const selectedHere = selectedEdge !== null && selectedEdge.source === source.domain ? selectedEdge : null;
              // The actor's own party, as the domain table marks it: the site
              // itself, or another site. The name here is a display host,
              // so the map's rule reads the hosts behind it.
              const sameSite = attributionSourceIsSite(run, source.domain);
              return (
                <div className={`attribution-group${sameSite ? " is-site" : ""}`} key={source.domain}>
                  <p className="attribution-actor">
                    <span className="attribution-actor-name">{source.domain}</span>
                    <span className="attribution-actor-detail">
                      {actorRoleLabel(source.role)} · {plural(source.destinations, "destination")}
                    </span>
                  </p>
                  <ul className="attribution-edge-list">
                    {own.map((edge) => {
                      const key = edgeKey(edge);
                      const isSelected = key === selectedKey;
                      const marks = figureMarks(edge.requests, coverage.lowerBound);
                      return (
                        <li key={`${edge.source}->${edge.dest}-control`}>
                          <button
                            type="button"
                            className={`attribution-edge-control${isSelected ? " is-selected" : ""}`}
                            aria-pressed={isSelected}
                            onClick={() => setSelectedKey(isSelected ? null : key)}
                          >
                            <span className="attribution-edge-pair">
                              <span className="visually-hidden">{truncateMiddle(edge.source, 26)} to </span>
                              {truncateMiddle(edge.dest, 26)}
                            </span>
                            <span className="attribution-edge-meta">
                              {edge.requestsPhrase}
                              <span className="visually-hidden"> · {actorRoleLabel(edge.role)}</span>
                            </span>
                            {edge.tracker && (
                              <span className="attribution-edge-service">
                                <span className="visually-hidden"> · </span>catalogued service
                              </span>
                            )}
                            <span className="a-marks" aria-hidden="true">
                              {marks.run !== "" && <span className="a-run">{marks.run}</span>}
                              {marks.held !== null && (
                                <span className="a-tail">
                                  {marks.held !== "" && <span className="a-run">{marks.held}</span>}
                                  <b className="a-open" />
                                </span>
                              )}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {selectedHere && (
                    <div className="attribution-selection-open">
                      <p className="attribution-selection-detail">
                        {selectedHere.source} to {selectedHere.dest} ·{" "}
                        {selectedHere.requestsPhrase} · {actorRoleLabel(selectedHere.role)}
                      </p>
                      <a
                        className="glossary-link"
                        href={buildEvidenceHash({
                          section: "requests",
                          ...(arm ? { arm } : {}),
                          pair: { actor: selectedHere.source, destination: selectedHere.dest }
                        })}
                      >
                        Show these request rows
                      </a>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {/* The one status region: it announces the selection, whose visible
              detail is under its actor's block, and holds the prompt until
              there is one. */}
          <div className="attribution-selection" role="status" aria-live="polite">
            {selectedEdge ? (
              <p className="visually-hidden">
                {selectedEdge.source} to {selectedEdge.dest} ·{" "}
                {selectedEdge.requestsPhrase} · {actorRoleLabel(selectedEdge.role)}
              </p>
            ) : (
              <p className="attribution-selection-detail muted">
                Select a relationship to see its detail and open the rows behind it.
              </p>
            )}
          </div>
        </>
      ) : edges.length > 0 ? (
        <>
          <p className="visually-hidden" id={scrollDescriptionId}>
            Horizontally scrollable visual map. A text list of every relationship drawn in it follows.
          </p>
          <div
            className="causal-graph-scroll"
            role="region"
            aria-labelledby={headingId}
            aria-describedby={scrollDescriptionId}
            tabIndex={0}
          >
            <svg
              className="causal-graph"
              viewBox={`0 0 ${width} ${height}`}
              aria-hidden="true"
              focusable="false"
            >
              {edges.map((edge) => {
                const y1 = columnY(sources.length, sourceIndex.get(edge.source) ?? 0);
                const y2 = columnY(destinations.length, destIndex.get(edge.dest) ?? 0);
                const x1 = colW;
                const x2 = rightX;
                const mx = (x1 + x2) / 2;
                const strokeWidth = 1.5 + (edge.requests / maxReq) * 5;
                const key = edgeKey(edge);
                const isSelected = key === selectedKey;
                return (
                  <path
                    key={`${edge.source}->${edge.dest}`}
                    className={`causal-edge${edge.tracker ? " causal-edge-tracker" : ""}${
                      selecting ? (isSelected ? " is-selected" : " is-muted") : ""
                    }`}
                    d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`}
                    strokeWidth={strokeWidth}
                    fill="none"
                    onClick={() => setSelectedKey(isSelected ? null : key)}
                  >
                    <title>{`${edge.source} to ${edge.dest}: ${edge.requestsPhrase}`}</title>
                  </path>
                );
              })}
              {/* Nodes dim with the selection but do not take it. A node with
                  several relationships has no single edge to select, and an
                  earlier draft resolved that by selecting whichever edge came
                  first in `edges`, which is arbitrary edge selection wearing a
                  node's label. Selection stays edge-only, so every selectable
                  thing has exactly one meaning and exactly one button in the
                  control list below. True node selection, highlighting every
                  incident path, is a real feature and needs its own controls in
                  that list; it is deliberately not smuggled in here. */}
              {sources.map((source, index) => {
                const y = columnY(sources.length, index) - nodeH / 2;
                return (
                  <g
                    key={`s-${source.domain}`}
                    className={`causal-node causal-node-source${
                      selecting && !relatedToSelection(source.domain, "\u0000")
                        ? " is-muted"
                        : ""
                    }`}
                  >
                    <title>{source.domain}</title>
                    <rect x={0} y={y} width={colW} height={nodeH} rx={8} />
                    <text x={12} y={y + 18} className="causal-node-label">
                      {truncateMiddle(source.domain)}
                    </text>
                    <text x={12} y={y + 34} className="causal-node-detail">
                      {actorRoleLabel(source.role)} · {plural(source.destinations, "destination")}
                    </text>
                  </g>
                );
              })}
              {destinations.map((dest, index) => {
                const y = columnY(destinations.length, index) - nodeH / 2;
                return (
                  <g
                    key={`d-${dest.label}`}
                    className={`causal-node causal-node-dest${dest.tracker ? " causal-node-tracker" : ""}${
                      selecting && !relatedToSelection("\u0000", dest.label) ? " is-muted" : ""
                    }`}
                  >
                    <title>{dest.label}</title>
                    <rect x={rightX} y={y} width={colW} height={nodeH} rx={8} />
                    <text x={rightX + 12} y={y + 18} className="causal-node-label">
                      {truncateMiddle(dest.label)}
                    </text>
                    <text x={rightX + 12} y={y + 34} className="causal-node-detail">
                      {dest.requestsLabel} {dest.requests === 1 ? "request" : "requests"}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
          <ul className="attribution-edge-list">
            {edges.map((edge) => {
              const key = edgeKey(edge);
              const isSelected = key === selectedKey;
              return (
                <li key={`${edge.source}->${edge.dest}-control`}>
                  <button
                    type="button"
                    className={`attribution-edge-control${isSelected ? " is-selected" : ""}`}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedKey(isSelected ? null : key)}
                  >
                    <span className="attribution-edge-pair">
                      {truncateMiddle(edge.source, 26)} to {truncateMiddle(edge.dest, 26)}
                    </span>
                    <span className="attribution-edge-meta">
                      {edge.requestsPhrase} · {actorRoleLabel(edge.role)}
                      {edge.tracker ? " · catalogued service" : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="attribution-selection" role="status" aria-live="polite">
            {selectedEdge ? (
              <>
                <p className="attribution-selection-detail">
                  {selectedEdge.source} to {selectedEdge.dest} ·{" "}
                  {selectedEdge.requestsPhrase} · {actorRoleLabel(selectedEdge.role)}
                </p>
                {/* The label carries no count on purpose. The quantity lives in
                    the line above, where it is formatted as a floor on a
                    censored capture; a link that restated it could contradict
                    the rows it opens when the log's own screen cap applies. */}
                <a
                  className="glossary-link"
                  href={buildEvidenceHash({
                    section: "requests",
                    ...(arm ? { arm } : {}),
                    pair: { actor: selectedEdge.source, destination: selectedEdge.dest }
                  })}
                >
                  Show these request rows
                </a>
              </>
            ) : (
              <p className="attribution-selection-detail muted">
                Select a relationship to see its detail and open the rows behind it.
              </p>
            )}
          </div>
        </>
      ) : (
        <p className="attribution-map-empty">
          {/* The owner approved the shorter heading and sentence for the
              screen (the report page and the homepage result); paper keeps
              its own wording. */}
          {printComplete
            ? "No retained third-party request has one recorded actor to draw."
            : "No retained third-party request has one recorded actor."} This is not evidence that no actor was involved: the visit may have reported no actor or several actors for the same request.
        </p>
      )}
      {totalEdges > edges.length && (
        <p className="muted row-more">
          Showing the {edges.length} highest-volume attribution paths of {plural(totalEdges, "recorded path")}.
          The per-domain counts above cover only the paths {printComplete ? "drawn" : "listed"} here; open the report JSON for the full set.
        </p>
      )}
      {edges.length > 0 && (
        <>
          {/* Kept verbatim as the PRINT text equivalent of a diagram that may not
              survive the page width, which the print stylesheet opts in by name.
              Now aria-hidden: the button list above carries the same
              relationships as real controls, so leaving this exposed would read
              every relationship to a screen reader twice. */}
          <h3
            className="visually-hidden print-text-equivalent"
            aria-hidden="true"
          >
            Relationships shown in the request attribution map
          </h3>
          <ol className="visually-hidden print-text-equivalent" aria-hidden="true">
            {edges.map((edge) => (
              <li key={`${edge.source}->${edge.dest}-text`}>
                {edge.requestsPhrase} to {edge.dest}
                {edge.tracker ? ", a catalogued service" : ""}, recorded as {actorPhrase(edge.role)} {edge.source}.
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

export { CausalityGraph };
