"use client";
import { VisitSectionHeading, useEvidenceIds } from "./print-mode";

import { AlertTriangle, ChevronDown, Cookie, Database } from "lucide-react";
import { useMemo, useState } from "react";
import { PRINT_ROW_CAPS } from "@/lib/print-row-caps";
import { usePrintComplete } from "./print-mode";
import {
  STATE_CHANGE_ROW_LIMIT,
  buildVisitPhaseEvidence,
  visitPhaseSpanLabel,
  type MutationTally,
  type VisitPhaseRow
} from "@/lib/report-phase-evidence";
import { plural } from "@/lib/text-format";
import { familyUnsupportedOnRun, type RunView } from "@/lib/scan-report-views";

/**
 * The v2-only, per-run phase surface. It follows the report shell's selected
 * arm because the shell passes the currently displayed RunView. Legacy v1
 * views return null rather than presenting derived stand-ins as recorded fact.
 */
export function VisitPhasesAndStateChanges({ run }: { run: RunView }) {
  const evidenceId = useEvidenceIds();
  const printComplete = usePrintComplete();
  const LedgerHeading = printComplete ? "h4" : "h3";
  const evidence = useMemo(() => buildVisitPhaseEvidence(run), [run]);
  const [ledgerOpened, setLedgerOpened] = useState(false);

  if (evidence === null) return null;

  const shownChanges = evidence.changes.slice(
    0,
    printComplete ? PRINT_ROW_CAPS.stateChanges : STATE_CHANGE_ROW_LIMIT
  );
  const cookieUnsupported = familyUnsupportedOnRun(run, "cookies");
  const storageUnsupported = familyUnsupportedOnRun(run, "storage");
  const ledgerUnsupported = cookieUnsupported || storageUnsupported;
  const ledgerIncomplete =
    (evidence.cookieLedgerIncomplete && !cookieUnsupported) ||
    (evidence.storageLedgerIncomplete && !storageUnsupported);
  const incompleteFamilies = [
    evidence.cookieLedgerIncomplete && !cookieUnsupported ? "cookie" : null,
    evidence.storageLedgerIncomplete && !storageUnsupported ? "storage" : null
  ].filter((family): family is string => family !== null);

  return (
    <section className="data-section visit-phase-evidence" id={evidenceId("visit-phases")} aria-labelledby={evidenceId("visit-phases-title")}>
      <div className="section-heading visit-phase-heading">
        <div>
          <p className="eyebrow">Recorded visit structure</p>
          <VisitSectionHeading id={evidenceId("visit-phases-title")}>Visit phases &amp; state changes</VisitSectionHeading>
        </div>
        <span className="count-badge">{plural(evidence.phases.length, "phase")}</span>
      </div>

      <p className="visit-phase-intro">
        Request counts are retained request rows whose start fell in each phase. A phase with no retained rows does not
        prove that no traffic occurred; some phase traffic can be intentionally excluded from the public request log.
        The separate typing and policy checks take no cookie or storage snapshots.
      </p>

      {evidence.cookieLedgerMismatch && !cookieUnsupported && (
        <p className="state-change-warning">
          The cookie changes do not reconcile with the final cookie list before any verification reload.
          The changes cannot establish how many cookies were present at each step.
        </p>
      )}
      <div className="table-wrap visit-phase-table" role="region" aria-label="Visit phase evidence table" tabIndex={0}>
        <table>
          <caption className="visually-hidden">
            Each recorded phase of the visit, with its span from run start and what it observed.
          </caption>
          <thead>
            <tr>
              <th scope="col">Phase</th>
              <th scope="col">Span from run start</th>
              <th scope="col">Recorded requests</th>
              <th scope="col">Third-party</th>
              <th scope="col">Catalog-matched requests</th>
              <th scope="col">Cookie records</th>
              <th scope="col">Storage records</th>
            </tr>
          </thead>
          <tbody>
            {evidence.phases.map((phase) => (
              <tr key={phase.phaseId}>
                <td data-label="Phase">
                  <strong>{phase.label}</strong>
                  <small className="phase-code">P{phase.phaseId} · {phase.kind}</small>
                </td>
                <td className="mono" data-label="Span from run start">{visitPhaseSpanLabel(phase)}</td>
                <td data-label="Recorded requests">
                  {phase.requestCounts ? (
                    phase.requestCounts.totalRequests.toLocaleString("en-US")
                  ) : (
                    <span className="muted">No retained rows</span>
                  )}
                </td>
                <td data-label="Third-party">
                  {phase.requestCounts ? (
                    phase.requestCounts.thirdPartyRequests.toLocaleString("en-US")
                  ) : (
                    <span className="muted">No retained rows</span>
                  )}
                </td>
                <td data-label="Catalog-matched requests">
                  {phase.requestCounts ? (
                    phase.requestCounts.knownTrackerRequests.toLocaleString("en-US")
                  ) : (
                    <span className="muted">No retained rows</span>
                  )}
                </td>
                <MutationTallyCell
                  family="cookies"
                  phase={phase}
                  tally={phase.cookieChanges}
                  unsupported={cookieUnsupported}
                />
                <MutationTallyCell
                  family="storage"
                  phase={phase}
                  tally={phase.storageChanges}
                  unsupported={storageUnsupported}
                />
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <details
        className="disclosure state-change-disclosure"
        // Same pairing as the request log: onToggle never fires for an element
        // that mounts open, so the body gate below tests printComplete too.
        open={printComplete || undefined}
        onToggle={(event) => {
          if (event.currentTarget.open) setLedgerOpened(true);
        }}
      >
        <summary className="section-heading">
          <LedgerHeading>Cookie &amp; storage snapshot ledger</LedgerHeading>
          <span className="count-badge">{plural(evidence.changes.length, "change record")}</span>
          <ChevronDown className="disclosure-chevron" size={16} aria-hidden="true" />
        </summary>

        {printComplete || ledgerOpened ? (
          <div className="state-change-content">
            <p className="state-change-caveat">
              Changes are inferred from privacy-filtered snapshots at phase boundaries, not instrumented browser write
              events. Cookie values are never recorded; storage values are omitted and only byte counts remain.
              Cookies sharing a name, domain and path may be indistinguishable. Changes describe differences between snapshots.
            </p>

            {ledgerUnsupported && (
              <p className="state-change-warning">
                Cookie and storage state evidence was not captured by this request-only PageGraph import. Its empty
                ledgers are unavailable measurements, not observed zeroes.
              </p>
            )}

            {ledgerIncomplete && (
              <p className="state-change-warning">
                <AlertTriangle size={15} aria-hidden="true" />
                Some {incompleteFamilies.join(" and ")} evidence was incomplete or clipped, so this public change
                ledger is partial.
              </p>
            )}

            {shownChanges.length > 0 ? (
              <ol className="state-change-list">
                {shownChanges.map((change) => {
                  const Icon = change.family === "cookie" ? Cookie : Database;
                  return (
                    <li key={change.id} className="state-change-row">
                      <Icon size={16} aria-hidden="true" />
                      <div>
                        <div className="state-change-meta">
                          <span>P{change.phaseId} · {change.phaseLabel}</span>
                          <span className={`state-change-op op-${change.operation}`}>{change.operationLabel}</span>
                        </div>
                        <strong>{change.subjectLabel}</strong>
                        <small>{change.context}</small>
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="table-empty">
                {ledgerUnsupported
                  ? "Cookie and storage snapshot changes were not captured by this PageGraph import."
                  : ledgerIncomplete
                  ? "No complete cookie or storage snapshot-change records are available for this visit."
                  : "No cookie or storage snapshot changes were recorded for this visit."}
              </p>
            )}

            {evidence.hiddenNameRecords > 0 && (
              <p className="state-change-note">
                {plural(evidence.hiddenNameRecords, "change record")} {evidence.hiddenNameRecords === 1 ? "hides" : "hide"} unreviewed names or keys because they can
                contain identifiers.
              </p>
            )}
            {evidence.changes.length > shownChanges.length && (
              <p className="row-more">
                Showing the first {shownChanges.length.toLocaleString("en-US")} of{" "}
                {evidence.changes.length.toLocaleString("en-US")} recorded snapshot changes. Export JSON for the full
                ledger.
              </p>
            )}
          </div>
        ) : (
          <p className="muted disclosure-lazy-note">
            Open the snapshot ledger to render its bounded first {STATE_CHANGE_ROW_LIMIT} change records.
          </p>
        )}
      </details>
    </section>
  );
}

function MutationTallyCell({
  family,
  phase,
  tally,
  unsupported
}: {
  family: "cookies" | "storage";
  phase: VisitPhaseRow;
  tally: MutationTally;
  unsupported: boolean;
}) {
  if (unsupported) {
    return (
      <td data-label={family === "cookies" ? "Cookie records" : "Storage records"}>
        Not captured
        <small className="phase-incomplete">PageGraph unsupported</small>
      </td>
    );
  }
  if (phase.noStateSnapshot) {
    return <td data-label={family === "cookies" ? "Cookie records" : "Storage records"}>Not read in this phase</td>;
  }
  const incomplete = phase.incompleteFamilies.includes(family);
  const additions = phase.kind === "passive-load" ? "present" : "appeared";
  const parts = [
    tally.added > 0 ? `${tally.added.toLocaleString("en-US")} ${additions}` : null,
    tally.changed > 0 ? `${tally.changed.toLocaleString("en-US")} changed` : null,
    tally.removed > 0 ? `${tally.removed.toLocaleString("en-US")} absent` : null
  ].filter((part): part is string => part !== null);

  return (
    <td data-label={family === "cookies" ? "Cookie records" : "Storage records"}>
      {parts.length > 0 ? parts.join(" · ") : "0 retained"}
      {incomplete && <small className="phase-incomplete">Ledger partial</small>}
    </td>
  );
}
