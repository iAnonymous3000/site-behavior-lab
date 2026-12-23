import { publishedReportCorrections } from "@/lib/published-report-corrections";
import { completeDocumentExportRefusal } from "@/lib/complete-document-export";
import { reportPdfExportQuery } from "@/lib/report-pdf-export-query";
import Link from "next/link";
import type { ReactNode } from "react";
import { CLAIM_BOUNDARY, claimBoundaryParagraph } from "@/lib/claim-boundary";
import type { ReportCorrections } from "@/lib/corrections-ledger";
import {
  detectorCalibrationReaderSentence,
  withRunApplicability
} from "@/lib/detector-calibration-reader";
import { committedDetectorCalibrationReaderClaims } from "@/lib/detector-calibration-source";
import { COVERAGE_BOUNDARY_PATH, coverageBoundarySentence } from "@/lib/detector-coverage-boundary";
import { reportActivation } from "@/lib/report-trust";
import { formatReportTimestamp } from "@/lib/report-visit-summary";
import { runQualitySummary } from "@/lib/scan-report-censorship";
import { crossSiteLandingNote } from "@/lib/report-subject-landing";
import {
  completedVisitsPhrase,
  reportDetectorScope,
  runVisitLabel,
  schemaProvenanceLabel,
  type ReportView,
  type RunView
} from "@/lib/scan-report-views";
import { printableReportHref, reportPdfHref, sitePagesBasePath } from "@/lib/site-url";
import { displayHost } from "@/lib/text-format";

const SOURCE_REPOSITORY = "https://github.com/iAnonymous3000/site-behavior-lab";

/** The saved and print routes supply the same record. The summary
 * carries limitations and the receipt follows the evidence. */
export function ReportPageContext({
  corrections,
  id,
  identity,
  permanent,
  reportUrl,
  view
}: {
  corrections: ReportCorrections;
  id: string;
  permanent: boolean;
  identity: ReactNode;
  reportUrl: string;
  view: ReportView;
}) {
  const activation = reportActivation({ id, reportUrl, siteHistoryAvailable: permanent, view });
  const profileHref = activation.profilePath
    ? `${sitePagesBasePath()}${activation.profilePath}/`
    : null;

  return (
    <div className="report-page-context">
      <nav className="report-breadcrumbs" aria-label="Breadcrumb">
        <ol>
          <li><Link href="/">Home</Link></li>
          <li aria-hidden="true">/</li>
          <li><Link href="/directory/">Scanned sites</Link></li>
          {profileHref && (
            <>
              <li aria-hidden="true">/</li>
              <li><a href={profileHref}>{displayHost(view.domain)}</a></li>
            </>
          )}
          <li aria-hidden="true">/</li>
          <li aria-current="page">Report</li>
        </ol>
      </nav>

      {identity}

      {(corrections.currentSubjectEvent || corrections.replacementEvents.length > 0) && (
        <ReportCorrectionNotice corrections={corrections} />
      )}

    </div>
  );
}

/**
 * Integrity and provenance for one report, rendered AFTER the evidence.
 *
 * Deliberately in this file rather than a new one: `lib/print-contract.test.ts`
 * and `lib/print-route-contract.test.ts` read this module as the single home of
 * the receipt's pinned copy ("Evidence receipt", "Printable version", "Open
 * PDF"), and splitting it across two files is exactly the drift those tests
 * exist to catch.
 */
export function ReportEvidenceReceipt({
  benchmarkScope,
  id,
  jsonHref,
  evidenceSha256,
  permanent,
  provenanceHref,
  view
}: {
  /**
   * The cohort the server-rendered bottom line ranks against, when it ranks
   * (Finding.benchmarkScope). The permalink has no methodology block until
   * the explorer opens, so the receipt states it there.
   */
  benchmarkScope?: string;
  id: string;
  jsonHref: string;
  evidenceSha256?: string;
  permanent: boolean;
  provenanceHref: string | null;
  view: ReportView;
}) {
  const detectorScope = reportDetectorScope(view);
  // No printable or PDF control for a report those documents cannot carry in
  // full; the explorer's header hides its PDF control the same way.
  const pdfHref = completeDocumentExportRefusal(view) ? null : reportPdfHref(id);
  const boundPdfHref = pdfHref && `${pdfHref}?${reportPdfExportQuery(id, evidenceSha256)}`;
  return (
    <section className="evidence-receipt" id="receipt" aria-labelledby="evidence-receipt-title">
        <p className="evidence-receipt-retention">
          {permanent
            ? "This versioned report is currently retained in the public corpus. Follow the currently retained site history, repeat the same public route when it is available, or request a transparent evidence correction."
            : `This saved report records ${completedVisitsPhrase(view, "controlled")}. Repeat the same public route when it is available, or report an evidence problem before the share expires.`}
        </p>
        <div className="evidence-receipt-heading">
          <div>
            <p className="eyebrow">Integrity and provenance</p>
            <h2 id="evidence-receipt-title">Evidence receipt</h2>
          </div>
          <div className="evidence-receipt-links">
            <a className="secondary-button" href={jsonHref}>Open report JSON</a>
            {publishedReportCorrections(view.reportId).currentSubjectEvent && (
              <a className="secondary-button" href={sitePagesBasePath() + "/corrections.json"}>Download corrections with this JSON</a>
            )}
            {provenanceHref && <a className="secondary-button" href={provenanceHref}>Open provenance sidecar</a>}
            {pdfHref && (
              <a className="secondary-button" href={printableReportHref(`${new URL(pdfHref).origin}/reports/${id}/`)}>Printable version</a>
            )}
            {boundPdfHref && <>
              <a className="secondary-button" href={`${boundPdfHref}&download=bundle`}
                target="_blank" rel="noopener">Download PDF + evidence<span className="visually-hidden"> (opens in a new tab)</span></a>
              <a className="secondary-button" href={boundPdfHref}
                target="_blank" rel="noopener">Open PDF<span className="visually-hidden"> (opens in a new tab)</span></a>
            </>}

          </div>
        </div>

        <dl className="evidence-receipt-summary">
          <ReceiptFact term="Report ID"><code>{id}</code></ReceiptFact>
          <ReceiptFact term="Site"><span>{displayHost(view.domain)}</span></ReceiptFact>
          <ReceiptFact term={view.reportType === "comparison" ? "Visit date" : "Scan date"}>
            <time dateTime={(view.latestRunAt ?? view.scannedAt) ?? undefined}>
              {formatTimestamp(view.latestRunAt ?? view.scannedAt)}
            </time>
          </ReceiptFact>
          <ReceiptFact term="Schema"><span>{schemaProvenanceLabel(view)}</span></ReceiptFact>
        </dl>

        <details className="evidence-receipt-details">
          <summary>Verify recorded provenance</summary>
          <div className="evidence-receipt-runs">
            {view.runs.map((run, index) => (
              <RunReceipt key={`${run.label ?? "visit"}-${run.startedAt ?? index}`} run={run} view={view} />
            ))}
          </div>
          <p className="evidence-receipt-note">
            Recorded provenance is self-reported measurement metadata, not a cryptographic attestation. The public
            versioned report JSON contains the retained public evidence; see the <Link href="/methodology/">methodology</Link> for
            interpretation and retention limits.
          </p>
        </details>

        {/* Deliberately OUTSIDE the details above. These two sentences qualify
            every number on the page, and a reader who forwards this report is
            the one most likely to need them. Behind a collapsed summary they
            reached nobody who had not already gone looking. */}
        <div className="evidence-receipt-boundaries">
          <p className="evidence-receipt-note">
            {coverageBoundarySentence()}{" "}
            <Link href={COVERAGE_BOUNDARY_PATH}>Read the published coverage boundary</Link>.
          </p>
          {/* Derived here, at render, from the committed studies re-analyzed
              against the CURRENT release identity, never read from the report.
              A study stops supporting its rate when any bound identity moves,
              and one of those is the build commit that ran it, so any later
              build ends it unless a verified candidate binding proves the
              build carries only evidence. A stored
              sentence would go on asserting a number the analyzer had already
              withdrawn. */}
          <p className="evidence-receipt-note">
            {detectorCalibrationReaderSentence(
              withRunApplicability(
                committedDetectorCalibrationReaderClaims(detectorScope.qualified),
                new Set(detectorScope.rateApplicable)
              )
            )}{" "}
            <Link href="/methodology/#detector-calibration">How detector accuracy is measured</Link>.
          </p>
          {/* The bottom-line card says it ranks against this report's cohort;
              which cohort, and its coverage, is stated here. */}
          {benchmarkScope && <p className="evidence-receipt-note">{benchmarkScope}</p>}
          {CLAIM_BOUNDARY && (
            <p className="evidence-receipt-note">
              Approved use boundary: {claimBoundaryParagraph(CLAIM_BOUNDARY)}{" "}
              Recorded in this project&apos;s release manifest on{" "}
              <time dateTime={CLAIM_BOUNDARY.decidedAt}>{CLAIM_BOUNDARY.decidedAt.slice(0, 10)}</time>.
            </p>
          )}
        </div>
    </section>
  );
}

function ReportCorrectionNotice({ corrections }: { corrections: ReportCorrections }) {
  const event = corrections.currentSubjectEvent ?? corrections.replacementEvents.at(-1)!;
  const isReplacement = corrections.currentSubjectEvent === null;
  // A privacy replacement's subject events were recorded against its removed
  // original, which the ledger names instead of this report. Say so, and list
  // the privacy event beside them.
  const privacyEvent = corrections.privacyReplacementOf
    ? corrections.replacementEvents.find(item => item.state === "privacy-superseded")
    : undefined;
  const listedEvents = isReplacement
    ? [event]
    : privacyEvent
      ? [...corrections.subjectEvents, privacyEvent]
      : corrections.subjectEvents;
  return (
    <section
      className={`report-correction-notice state-${event.state}`}
      aria-labelledby="report-correction-title"
      role={corrections.suppressIndexing ? "alert" : "status"}
    >
      <p className="eyebrow">Public corrections ledger · {event.eventId}</p>
      <h2 id="report-correction-title">
        {isReplacement
          ? "This report is replacement evidence"
          : event.state === "active"
            ? "This report has a reviewed clarification"
            : `This report was ${event.state}`}
      </h2>
      {listedEvents.map(item => <p key={item.eventId}><strong>{item.eventId}:</strong> {item.summary}</p>)}
      {corrections.privacyReplacementOf && (
        <p>
          This report is the redacted replacement for <code>{corrections.privacyReplacementOf}</code>, which was
          removed for privacy and has no page. Correction events recorded against that report apply to this one.
        </p>
      )}
      {(event.replacementReportIds?.length ?? 0) > 0 && !isReplacement && (
        <p className="report-correction-replacements">
          Replacement evidence:{" "}
          {event.replacementReportIds?.map((id) => (
            <Link href={`/reports/${id}/`} key={id}><code>{id}</code></Link>
          ))}
        </p>
      )}
      <p><a href={event.detailsUrl}>Read the public review record</a></p>
    </section>
  );
}

function RunReceipt({ run, view }: { run: RunView; view: ReportView }) {
  const provenance = run.provenance;
  const toolchain = run.toolchainIdentity;
  const label = runVisitLabel(run, view);
  const landingNote = crossSiteLandingNote(run);

  return (
    <section className="evidence-receipt-run" aria-label={label}>
      <h3>{label}</h3>
      <dl>
        <ReceiptFact term="Started"><time dateTime={run.startedAt ?? undefined}>{formatTimestamp(run.startedAt)}</time></ReceiptFact>
        <ReceiptFact term="Run quality"><span>{runQualitySummary(run)}</span></ReceiptFact>
        {landingNote && <ReceiptFact term="Requested site"><span>{landingNote}</span></ReceiptFact>}
        <ReceiptFact term="Scanner"><span>{run.conditions.automation}</span></ReceiptFact>
        <ReceiptFact term="Browser"><span>{run.conditions.browserVersion ?? "not recorded"}</span></ReceiptFact>
        <ReceiptFact term="Redaction"><span>{run.redactionVersion === null ? "not recorded by this schema" : `version ${run.redactionVersion}`}</span></ReceiptFact>
        {provenance ? (
          <>
            <ReceiptFact term="Methodology"><code>{provenance.methodologyVersion}</code></ReceiptFact>
            <ReceiptFact term="Source commit"><CommitValue value={provenance.buildCommit} /></ReceiptFact>
            <ReceiptFact term="Detector registry">
              <span>{provenance.detectorRegistry.version}</span>
              <code>{provenance.detectorRegistry.digest}</code>
            </ReceiptFact>
            {provenance.sourceArtifactDigest && (
              <ReceiptFact term="Source artifact digest"><code>{provenance.sourceArtifactDigest}</code></ReceiptFact>
            )}
          </>
        ) : (
          <ReceiptFact term="Provenance"><span>Exact build and instrument digests were not recorded by this legacy schema.</span></ReceiptFact>
        )}
        {toolchain && (
          <>
            <ReceiptFact term="Tracker catalog digest"><code>{toolchain.trackerCatalogDigest}</code></ReceiptFact>
            {toolchain.adblock && (
              <ReceiptFact term="Brave-list instrument">
                <span>engine {toolchain.adblock.engineVersion}</span>
                <code>{toolchain.adblock.manifestDigest}</code>
              </ReceiptFact>
            )}
            <ReceiptFact term="Normalization"><code>{toolchain.normalizationVersion}</code></ReceiptFact>
          </>
        )}
      </dl>
    </section>
  );
}

function ReceiptFact({ term, children }: { term: string; children: ReactNode }) {
  return <div><dt>{term}</dt><dd>{children}</dd></div>;
}

function CommitValue({ value }: { value: string }) {
  return /^[0-9a-f]{40}$/i.test(value) ? (
    <a href={`${SOURCE_REPOSITORY}/commit/${value}`} target="_blank" rel="noreferrer">
      <code>{value}</code>
      <span className="visually-hidden"> commit, opens in a new tab</span>
    </a>
  ) : <code>{value}</code>;
}

/** One formatter for every timestamp on the page, the visit summary's included. */
const formatTimestamp = formatReportTimestamp;
