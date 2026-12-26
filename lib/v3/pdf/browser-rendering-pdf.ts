/**
 * Decoupled PDF rendering for Site Behavior Lab v3.
 *
 * Project redacted reports into self-contained print HTML. Render through
 * Cloudflare Browser Rendering or the bounded local browser. Permanent PDFs
 * are cached by renderer version, report ID and digest.
 */

import { serviceLabelV3 } from "../policy-names";
import { REPORT_USE_PARAGRAPH } from "../../claim-boundary";
import { ReportPdfUnavailableError } from "../../report-pdf-unavailable";
import { SITE_SCOPE_CAVEAT } from "../../site-navigation";
import { buildReportHighlightsV3 } from "../scanner/summary";
import { parseReportExpiryMsV3 } from "../report-expiry";
import { REPORT_PDF_MAX_BYTES } from "../../report-pdf-limits";
import { readUpstreamV3, UpstreamHttpErrorV3 } from "../runtime/upstream-response";
import { waitForScanOperationV3 } from "../scanner/wait-for-operation";
import { incompleteTypingNoticeV3, typingEvidenceV3, typingSummaryV3 } from "../typing-evidence";
import { describeVisitComparisonsV3, renderVisitComparisonsHtmlV3 } from "../comparison-presentation";
import { BEACON_LIMIT, PARTY_SCOPE, TRACKING_SCOPE, findingsV3, visitSentence, printedFindings } from "../findings";
import { readerNoticesV3 } from "../reader-notices";
import { toPublicScanReportV3 } from "../public-report";
import { redactScanReportV3, snapshotStoredReportV3, storedReportV3Digest } from "../redaction";
import { describeConsentEvidenceV3, rejectControlLabelV3, describeUnknownStorageSizesV3, printPolicyEvidence } from "../report-evidence";
import { trackingCountDisplayV3, armCountDisplayV3, countProbeStatusV3, formatEntityCountsV3 } from "../count-format";
import { UNCONFIRMED_DELIVERY_NOTE_V3 } from "../summary-evidence";
import {
  beaconDisplayNamesV3,
  beaconEndpointModeLabelV3,
  formatLoadOutcomeV3,
  formatProbeNameV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  hasTransmissionWithoutReadbackV3,
  hasIncompleteScrollV3,
  visitEvidenceGapsV3,
  type ScanArmV3,
  type ScanReportV3
} from "../schema";
import { pdfBlobKeyV3, type BlobStoreV3 } from "../storage/blob-store";

export type CloudflareBrowserRenderingConfig = {
  accountId: string;
  apiToken: string;
  endpointBase?: string;
};

type Availability = {
  /** Null marks a permanent public report. Do not print temporary share URLs. */
  expiresAt?: string | null;
};

export type RenderPdfOptionsV3 = Availability & {
  cacheStore?: BlobStoreV3;
  /** Charge this request after the initial cache miss, even when joining another caller. */
  onCacheMiss?: () => void;
  cloudflareBrowserRendering?: CloudflareBrowserRenderingConfig;
  fetchImpl?: typeof fetch;
  /**
   * Optional local renderer fallback for self-hosted/non-Cloudflare deployments.
   * Its signal is the shared render's own deadline, never a caller's.
   */
  localHtmlToPdf?: (html: string, renderOptions?: { signal?: AbortSignal }) => Promise<Uint8Array>;
  /** This caller's signal: aborting it ends only this caller's wait, not a render others share. */
  signal?: AbortSignal;
  /** Tests only: makes the shared render's deadline signal (default: a PDF_RENDER_TIMEOUT_MS timeout). */
  renderDeadline?: () => AbortSignal;
};

export type RenderPdfResultV3 = {
  pdf: Uint8Array;
  source: "r2-cache" | "filesystem-cache" | "cache" | "cloudflare-browser-rendering" | "local-fallback";
};

/**
 * Render a self-contained, strict-CSP, XSS-escaped print HTML document for a
 * `ScanReportV3` suitable for Cloudflare Browser Rendering or browser print.
 */
export function renderReportV3PrintHtml(rawReport: ScanReportV3, options: Availability = {}): string {
  return printHtml(snapshotStoredReportV3(rawReport), options.expiresAt);
}

function findingList(arm: ScanArmV3, highlights: ScanReportV3["highlights"]): string {
  return printedFindings(arm, highlights)
    .map(
      (h) =>
        `<li class="hl"><strong>${esc(h.title)}</strong><div>${esc(h.detail)}</div></li>`
    )
    .join("");
}

function coverageForVisit(arm: ScanArmV3, version: string, comparison = false) {
  const storageNote = describeUnknownStorageSizesV3(arm, version);
  const banner = arm.consent.banner;
  const consentComplete = arm.loadOutcome === "ok" && arm.probes.consent.status === "complete";
  const consentPartial = arm.probes.consent.status === "partial";
  // A late arm deadline marks a consent check that ran as partial; say why.
  const consentDeadline = consentPartial && arm.probes.consent.reason === "arm-deadline-exceeded";
  const consentWithheld = arm.loadOutcome !== "ok" && arm.probes.consent.status === "complete";
  const consentCardValue = consentWithheld ? "Withheld" : banner.detected
    ? (banner.cmp ?? "Consent control detected")
    : consentComplete
      ? "None detected"
      : arm.probes.consent.reason === "legacy-consent-search"
        ? "Coverage unknown"
        : consentPartial
          ? "Incomplete"
          : "Not run";
  const consentControlsLine = consentWithheld
    ? "Consent controls were checked, but the result is withheld because the requested page was not confirmed."
    : banner.detected
    ? `Consent controls (${banner.cmp ?? "unidentified control"}): accept control ${banner.hasFirstLayerAccept ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"}, reject control ${rejectControlLabelV3(banner, consentComplete ? "Not detected by this scanner" : "Not checked completely").toLowerCase()}, settings entry ${banner.hasSettingsEntry ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"}.`
    : consentComplete
      ? "Consent controls: none detected by this scanner."
      : arm.probes.consent.reason === "legacy-consent-search"
        ? "This older recording cannot confirm consent search coverage."
        : consentDeadline
          ? `Consent controls: ${formatProbeReasonV3("arm-deadline-exceeded")}.`
          : consentPartial
            ? "Consent controls: the consent check did not finish during this visit."
            : "Consent controls: the consent check did not run during this visit.";

  const ks = arm.keystrokes;
  const ksProbe = arm.probes.keystrokes;
  const keystrokeCoverageLine =
    ksProbe.reason === "recorded-by-older-scanner"
      ? "The typing test: withheld (recorded by an older or unrecognized scanner version)."
      : hasTransmissionWithoutReadbackV3(arm)
      ? `The typing test: partial (${formatProbeReasonV3(ksProbe.reason)}). The scanner observed ${ks.leaks.length} pre-submission ${ks.leaks.length === 1 ? "transmission" : "transmissions"}.`
      : ks.leaks.length > 0
      ? `The typing test: ${ks.fieldsTyped} ${ks.fieldsTyped === 1 ? "field" : "fields"} exercised; ${ks.leaks.length} pre-submission transmission(s) observed.`
      : ks.fieldsTyped === 0
        ? ksProbe.reason === "input-readback-failed"
          ? "The typing test: could not finish because the test values it typed did not stay in the form fields."
          : ksProbe.reason === "probe-disabled" || ksProbe.reason === "input-search-excluded" || ksProbe.reason === "input-scenario-missing"
            ? `The typing test was skipped (${formatProbeReasonV3(ksProbe.reason)}).`
          : ksProbe.status === "partial" || ksProbe.status === "unavailable"
            ? // The test could not look for fields in full, so it has no count of eligible fields to state.
              `The typing test: ${ksProbe.status} (${formatProbeReasonV3(ksProbe.reason) ?? "incomplete"}); no field was exercised, so pre-submission transmission could not be tested.`
            : `The typing test: not exercised (0 eligible input fields, so pre-submission transmission could not be tested${ksProbe.reason && ksProbe.reason !== "no-eligible-input-fields" ? `, ${formatProbeReasonV3(ksProbe.reason)}` : ""}).`
        : !typingEvidenceV3(arm).covered
          ? incompleteTypingNoticeV3(arm)
          : `The typing test: complete (${ks.fieldsTyped} ${ks.fieldsTyped === 1 ? "field" : "fields"} exercised; no pre-submission transmission observed).`;

  const nonCompleteProbes = Object.entries(arm.probes)
    .filter(([name, probe]) => !(comparison && name === "policy" && probe?.status === "skipped" && !arm.conditions.policyCheck))
    .filter((entry): entry is [string, NonNullable<(typeof entry)[1]>] => Boolean(entry[1]) && countProbeStatusV3(entry[1]) !== "complete")
    .map(([name, p]) => {
      const reasonText = formatProbeReasonV3(p.reason);
      return `<li>${esc(formatProbeNameV3(name))}: <strong>${esc(countProbeStatusV3(p) ?? "unknown")}</strong>${reasonText ? ` (${esc(reasonText)})` : ""}${p.omittedCount ? `, ${p.omittedCount} omitted` : ""}</li>`;
    })
    .join("");
  const scroll = !arm.conditions.scrollCheck ? "Scrolling was turned off for this visit."
    : hasIncompleteScrollV3(arm) ? "The scroll check did not finish." : "";
  const summary = !scroll && !comparison && !visitEvidenceGapsV3(arm).length
    ? `<p>All ${Object.keys(arm.probes).length} checks reported complete coverage for this visit.</p>` : "";
  return {
    consentCardValue,
    html: `<p>${esc(consentControlsLine)}${arm.consent.mode === "observe" ? "" : ` ${esc(describeConsentEvidenceV3(arm.consent))}`}</p>
    ${storageNote ? `<p>${esc(storageNote)}</p>` : ""}
    <p>${esc(typingSummaryV3(arm, keystrokeCoverageLine))}</p>
    ${scroll ? `<p>${scroll}</p>` : ""}
    ${nonCompleteProbes ? `<ul>${nonCompleteProbes}</ul>` : summary}`
  };
}

function availability(report: ScanReportV3, expiresAt?: string | null): string {
  if (expiresAt === null) {
    return `<p>Permanent report on the publishing server · /v3/reports/${esc(encodeURIComponent(report.reportId))}</p>`;
  }
  const expiry = parseReportExpiryMsV3(expiresAt);
  return Number.isFinite(expiry)
    ? `<p>The online copy expires at ${new Date(expiry).toISOString()}. Save the JSON before then.</p>` : "";
}

function printHtml({ canonical, digest }: ReturnType<typeof snapshotStoredReportV3>, expiresAt?: string | null): string {
  const source = JSON.parse(canonical) as ScanReportV3;
  // Bind the exact JSON API representation separately from the redacted
  // evidence behind the cache key. Display-only qualifications are neither.
  const publicDigest = storedReportV3Digest(toPublicScanReportV3(source));
  // The text still passes through the current writer before presentation.
  // Neither the API digest nor the immutable cache key may depend on it.
  const report = toPublicScanReportV3(redactScanReportV3(source), "display");
  const arm = report.leadArm;
  const s = arm.summary;
  const comparison = describeVisitComparisonsV3(report);
  const interpretation = findingsV3(report);
  const review = interpretation.review;
  const version = report.provenance.scannerVersion;
  const baseline = coverageForVisit(arm, version);
  const footer = `<footer>
  <p>${esc(SITE_SCOPE_CAVEAT)} Missing observations cannot establish absence or compliance.</p>
  ${REPORT_USE_PARAGRAPH ? `<p>${esc(REPORT_USE_PARAGRAPH)}</p>` : ""}
  ${availability(report, expiresAt)}
      Site Behavior Lab v3 (${esc(report.provenance.scannerVersion)}, commit ${esc(report.provenance.buildCommit)}).
      Public JSON. Canonical SHA-256: ${esc(publicDigest)}.
      Redacted source report. Canonical SHA-256: ${esc(digest)}.
      These hashes cover canonical JSON. File formatting can change the byte hash.
      The report omits cookie values, storage values and URL query strings.
</footer>`;
  // Keep each heading with its limits. Group the hashes with the final
  // visit so the printer can move them together when they fit on one page.
  function coverageBlock(visit: number, content: string): string {
    const heading = visit === 1
      ? `<h2>${comparison.rows.length ? "Baseline " : ""}Check Coverage &amp; Measurement Scope</h2>`
      : `<h3>Visit ${visit} check coverage</h3>`;
    const last = visit === comparison.rows.length + 1;
    return `<div class="coverage">${heading}${content}${last ? footer : ""}</div>`;
  }
  const additionalVisits = comparison.rows.map(({ arm: other, heading }, index) => {
    const highlights = buildReportHighlightsV3(other, report.canonicalDomain, undefined,
      report.provenance.engineVersions.entityCatalogDigest);
    return `<div class="other">
      <h2>${esc(heading)} · Findings</h2>
      <ul class="hl-list">${findingList(other, highlights)}</ul>
      ${coverageBlock(index + 2, coverageForVisit(other, version, true).html)}
    </div>`;
  }).join("");

  const network = armCountDisplayV3(arm, "network");
  const entityCounts = formatEntityCountsV3(arm);
  const entityRows = s.topEntities
    .map(
      (e) =>
        `<tr><td>${esc(serviceLabelV3(e.entity))}</td><td>${esc(e.parentOrg)}</td><td>${esc(e.category)}</td><td class="num">${esc(network.format(e.requests))}</td><td class="num">${esc(network.format(e.domains))}</td></tr>`
    )
    .join("");

  const beaconRows = report.leadArm.beacons
    .map((b) => {
      const contactIds = getContactIdentifierCategoriesV3(b.identifierCategories);
      const endpointMode = beaconEndpointModeLabelV3(b);
      const empty = b.complete ? "none" : "Not fully read";
      return `<tr><td>${esc(beaconDisplayNamesV3(b).platform)}</td><td>${esc(b.endpointHost)}</td><td>${esc(endpointMode)}</td><td>${esc(b.events.join(", ") || (b.complete ? "No event identified" : empty))}</td><td>${esc(contactIds.join(", ") || empty)}</td></tr>`;
    })
    .join("");

  const cookies = armCountDisplayV3(arm, "cookies");
  const thirdPartyDomainsLabel = network.format(s.thirdPartyDomains);
  const requestsLabel = network.label ?? `${trackingCountDisplayV3(arm).format(s.trackingRequests)} / ${network.format(s.totalRequests)}`;
  const cookiesLabel = cookies.label ?? `${cookies.format(s.cookiesTotal)} (${cookies.format(s.longLivedCookies)} >30d)`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
<title>Site Behavior Lab Report: ${esc(report.canonicalDomain)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; font-size: 11px; line-height: 1.45; margin: 0; overflow-wrap: anywhere; }
  header { border-bottom: 2px solid #111827; padding-bottom: 10px; margin-bottom: 14px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: #4b5563; font-size: 10px; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 12px 0; }
  .card { border: 1px solid #d1d5db; border-radius: 6px; padding: 8px; }
  .card .val { font-size: 16px; font-weight: 700; }
  .card .lbl { font-size: 9px; color: #6b7280; text-transform: uppercase; }
  h2 { break-after: avoid; font-size: 13px; margin: 14px 0 6px; border-bottom: 1px solid #e5e7eb; padding-bottom: 3px; }
  ul.hl-list { list-style: none; padding: 0; margin: 0; }
  li.hl { border-left: 3px solid #6b7280; padding: 6px 8px; margin-bottom: 6px; background: #f9fafb; }
  li.hl-critical { border-left-color: #dc2626; background: #fef2f2; }
  li.hl-high { border-left-color: #ea580c; background: #fff7ed; }
  li.hl-medium { border-left-color: #d97706; background: #fffbeb; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 10px; }
  th, td { border-bottom: 1px solid #e5e7eb; padding: 4px 6px; text-align: left; }
  th { background: #f3f4f6; font-weight: 600; }
  th.endpoint { min-width: 16ch; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr, li.hl, .coverage, footer { break-inside: avoid; }
  h3 { break-after: avoid; font-size: 12px; margin: 10px 0 4px; }
  p, li { widows: 2; orphans: 2; }
  @media screen {
    body { margin: 16px auto; padding: 0 12px; max-width: 780px; font-size: 14px; }
    table { table-layout: fixed; font-size: 12px; }
    th.endpoint { min-width: 0; }
  }
  @media screen and (max-width: 540px) {
    .grid { grid-template-columns: repeat(2, 1fr); }
    td, th { padding: 4px 2px; }
    td.num, th.num { white-space: normal; }
  }
  .comparisons li { break-inside: avoid; margin-bottom: 4px; }
  caption { text-align: left; margin-bottom: 4px; }
  footer { margin-top: 16px; padding-top: 8px; border-top: 1px solid #d1d5db; font-size: 9px; color: #6b7280; }
</style>
</head>
<body>
  <header>
    <h1>${esc(report.canonicalDomain)}: Privacy &amp; Behavior Evidence</h1>
    <div class="meta">
      Report ID: ${esc(report.reportId)} · Scanned: ${esc(report.scannedAt)} · Region: ${esc(report.provenance.egressRegion)} · Device: ${esc(report.leadArm.conditions.device)}
    </div>
    <div class="meta">Final URL: ${esc(report.finalUrl)} · Outcome: ${esc(formatLoadOutcomeV3(report.leadArm.loadOutcome))} (HTTP ${report.leadArm.httpStatus ?? "n/a"})</div>
${report.provenance.pageIdentityReduced ? "<p>The stored address omits parts of the visited URL. It may represent more than one page.</p>" : ""}
    <div class="meta">${comparison.rows.length ? "Baseline visit" : esc(comparison.summary)} · ${esc(comparison.baseline.description)}</div>
    ${comparison.rows.length ? "" : `<div class="meta">${esc(comparison.baseline.gpcEvidence)}</div>`}
  </header>${readerNoticesV3(report).map(note => `<p>${esc(note)}</p>`).join("")}
  ${review ? `<p>${esc(review.finding)} ${esc(review.limit)} https://sitebehavior.org${esc(review.path)}</p>` : ""}

  <section class="grid">
    <div class="card"><div class="val">${esc(thirdPartyDomainsLabel)}</div><div class="lbl">Third-Party Domains</div></div>
    <div class="card"><div class="val">${esc(requestsLabel)}</div><div class="lbl">Tracking / Total Req</div></div>
    <div class="card"><div class="val">${esc(cookiesLabel)}</div><div class="lbl">Cookies</div></div>
    <div class="card"><div class="val">${esc(baseline.consentCardValue)}</div><div class="lbl">Consent Controls</div></div>
  </section>${comparison.baseline.deliveryUnconfirmed ? `<p>${esc(UNCONFIRMED_DELIVERY_NOTE_V3)}</p>` : ""}

  <h2>Analytics across visits</h2>
  <p>${esc(PARTY_SCOPE)} ${esc(TRACKING_SCOPE)}</p>
  ${interpretation.visits.map(v => `<p>Visit ${v.visit} · ${esc(visitSentence(v))}</p>`).join("")}
  <p>${esc(BEACON_LIMIT)}</p>
<h2>${comparison.rows.length ? "Baseline · " : ""}Key Observed Behaviors</h2>
<ul class="hl-list">${findingList(arm, report.highlights)}</ul>

  ${
    entityRows
      ? `<h2>Top Entities &amp; Corporate Groups (${esc(entityCounts)})</h2>
  <table><thead><tr><th>Entity</th><th>Parent Org</th><th>Category</th><th class="num">Requests</th><th class="num">Domains</th></tr></thead><tbody>${entityRows}</tbody></table>`
      : ""
  }

  ${
    beaconRows
      ? `<h2>Decoded Beacons</h2>
  <table><thead><tr><th>Request format</th><th class="endpoint">Endpoint Host</th><th>Endpoint Mode</th><th>Events</th><th>Contact-Data Fields</th></tr></thead><tbody>${beaconRows}</tbody></table>`
      : ""
  }

  ${printPolicyEvidence(arm, esc)}

${coverageBlock(1, baseline.html)}
${renderVisitComparisonsHtmlV3(comparison, esc)}
${additionalVisits}
</body>
</html>`;
}

type PdfFlight = {
  users: number;
  lookup?: Promise<Uint8Array | null>;
  retry?: Promise<Uint8Array | null>;
  render?: Promise<RenderPdfResultV3>;
};

// A permanent cache fill must never use another store's lookup or join a
// transient render. Entries live only for the duration of the shared work.
const flightKey = Symbol.for("site-behavior-lab.pdf-flights");
type Flights = {
  cachedFlights: WeakMap<BlobStoreV3, Map<string, PdfFlight>>;
  transientFlights: Map<string, PdfFlight>;
};
const host = globalThis as typeof globalThis & { [flightKey]?: Flights };
const { cachedFlights, transientFlights }: Flights = host[flightKey] ??= {
  cachedFlights: new WeakMap(), transientFlights: new Map()
};

function pdfFlights(store?: BlobStoreV3): Map<string, PdfFlight> {
  if (!store) return transientFlights;
  let flights = cachedFlights.get(store);
  if (!flights) {
    flights = new Map();
    cachedFlights.set(store, flights);
  }
  return flights;
}

const PDF_RENDER_TIMEOUT_MS = 30_000;

function isValidPdfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 && bytes.byteLength <= REPORT_PDF_MAX_BYTES &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

/** Retrieve a cached PDF or join a render for exactly the same report bytes. */
export async function renderReportV3Pdf(
  input: ScanReportV3,
  options: RenderPdfOptionsV3 = {}
): Promise<RenderPdfResultV3> {
  const { onCacheMiss, signal, expiresAt } = options;
  const cacheStore = typeof expiresAt === "string" ? undefined : options.cacheStore;
  if (signal?.aborted) throw new Error("PDF render aborted by caller.");
  if (!cacheStore) onCacheMiss?.();

  // Keep the immutable JSON already produced by hashing. Only a caller that
  // starts a render needs to parse it, even if the input changes during I/O.
  const snapshot = snapshotStoredReportV3(input);
  const cacheKey = pdfBlobKeyV3(input.reportId, undefined, undefined, snapshot.digest);
  const flightId = expiresAt === undefined ? cacheKey : `${cacheKey}|${expiresAt}`;
  const flights = pdfFlights(cacheStore);
  const flight: PdfFlight = flights.get(flightId) ?? { users: 0 };
  flights.set(flightId, flight);
  flight.users++;
  const release = () => {
    if (--flight.users === 0) flights.delete(flightId);
  };
  try {
    if (cacheStore) {
      const source = cacheStore.binaryBackend === "r2" ? "r2-cache" :
        cacheStore.binaryBackend === "filesystem" ? "filesystem-cache" : "cache";
      // Every reader observes the same result, including a delayed miss.
      // An independent recheck could outlive the render and start it again.
      const read = () => {
        // A replacement caller may arrive after the last waiter leaves.
        // Keep the pending read joinable, bounded even for a stalled store.
        flight.users++;
        const pending = waitForPdfTask(
          Promise.resolve().then(() => cacheStore.getBinary(cacheKey)),
          AbortSignal.timeout(60_000)
        );
        void pending.then(release, release);
        return pending;
      };
      flight.lookup ??= read();
      let cached: Uint8Array | null | undefined;
      try {
        cached = await waitForPdfTask(flight.lookup, signal);
      } catch (error) {
        if (!onCacheMiss || signal?.aborted) throw error;
      }
      if (cached && isValidPdfBytes(cached)) return { pdf: cached, source };
      onCacheMiss?.();
      if (signal?.aborted) throw new Error("PDF render aborted by caller.");
      // The route retries a failed read or invalid bytes once after charging
      // this caller. A second failure must propagate before any write.
      if (cached !== null) {
        flight.retry ??= read();
        const retry = await waitForPdfTask(flight.retry, signal);
        if (retry && isValidPdfBytes(retry)) return { pdf: retry, source };
      }
    }
    if (signal?.aborted) throw new Error("PDF render aborted by caller.");
    if (!flight.render) {
      const html = printHtml(snapshot, expiresAt);
      // The fill owns a reference too, even after all callers disconnect.
      flight.users++;
      const render = Promise.resolve().then(() => renderPdf(html, options))
        .catch(error => { throw renderFailure(error); });
      // A local export can be followed by immediate process exit. For
      // remote storage keep the result joinable during the bounded write
      // without charging the download for an R2 round trip.
      const ready = cacheStore ? render.then(async result => {
        try {
          await waitForPdfTask(cacheStore.putBinary(cacheKey, result.pdf, "application/pdf"), AbortSignal.timeout(15_000));
        } catch {
          console.error("PDF cache write failed.");
        }
        return result;
      }) : render;
      // Attach cleanup directly to the work that owns this reference. A
      // completed uncached request must not serve the next independent call.
      void ready.then(release, release);
      flight.render = cacheStore?.binaryBackend === "r2" ? render : ready;
    }
    return waitForPdfTask(flight.render, signal);
  } finally {
    release();
  }
}

function renderFailure(error: unknown) {
  if (error instanceof Error && error.name === "TimeoutError") {
    return new ReportPdfUnavailableError("PDF render timed out.");
  }
  if (error instanceof UpstreamHttpErrorV3 && (error.status === 429 || error.status >= 500)) {
    return new ReportPdfUnavailableError("The PDF rendering service is temporarily unavailable.");
  }
  return error;
}

async function renderPdf(
  html: string,
  options: RenderPdfOptionsV3
): Promise<RenderPdfResultV3> {
  if (options.cloudflareBrowserRendering) {
    const cfg = options.cloudflareBrowserRendering;
    const base = (cfg.endpointBase ?? "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
    const url = `${base}/accounts/${encodeURIComponent(cfg.accountId)}/browser-rendering/pdf`;
    const fetchFn = options.fetchImpl ?? fetch;

    const pdf = await readUpstreamV3(fetchFn, url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cfg.apiToken}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        html,
        pdfOptions: {
          tagged: true,
          outline: true,
          format: "a4",
          printBackground: true,
          preferCSSPageSize: true
        }
      }),
      signal: options.renderDeadline?.() ?? AbortSignal.timeout(PDF_RENDER_TIMEOUT_MS)
    }, "Cloudflare Browser Rendering PDF", REPORT_PDF_MAX_BYTES, "application/pdf");
    if (!isValidPdfBytes(pdf)) {
      throw new Error("Cloudflare Browser Rendering returned an invalid non-PDF payload");
    }
    return { pdf, source: "cloudflare-browser-rendering" };
  }

  if (options.localHtmlToPdf) {
    // The render runs to completion under its own deadline, so a caller
    // that leaves neither fails the others nor loses the cache fill.
    const deadline = options.renderDeadline?.() ?? AbortSignal.timeout(PDF_RENDER_TIMEOUT_MS);
    const pdf = await waitForScanOperationV3(options.localHtmlToPdf(html, { signal: deadline }), deadline);
    if (!isValidPdfBytes(pdf)) {
      throw new Error("Local PDF renderer returned an invalid non-PDF payload");
    }
    return { pdf, source: "local-fallback" };
  }

  throw new ReportPdfUnavailableError("No PDF renderer configured (configure Cloudflare Browser Rendering or localHtmlToPdf fallback)");
}

/** An abort ends only this caller's wait for a shared lookup or render. */
function waitForPdfTask<T>(
  task: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> {
  if (!signal) return task;
  if (signal.aborted) return Promise.reject(new Error("PDF render aborted by caller."));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("PDF render aborted by caller."));
    signal.addEventListener("abort", onAbort, { once: true });
    task.then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// ---------------------------------------------------------------------------
// Bounded local Playwright HTML -> PDF fallback (strictly offline, 1-slot,
// 60s idle shutdown, cached in R2 by `renderReportV3Pdf` on completion).
// ---------------------------------------------------------------------------

/** A deadline (AbortSignal.timeout) aborts with a TimeoutError; say so rather than blame a caller. */
function localPdfRenderAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof DOMException && reason.name === "TimeoutError"
    ? new ReportPdfUnavailableError("Local PDF render timed out.")
    : new Error("PDF render aborted by caller.");
}

/** Bound setup and rendering together. Dispose resources that arrive after
 * cancellation and never put a timed-out launch back in the shared slot. */
export async function renderHtmlToPdfLocallyV3(
  html: string,
  options: { signal?: AbortSignal } = {}
): Promise<Uint8Array> {
  if (options.signal?.aborted) throw localPdfRenderAbortError(options.signal);
  const { reservePdfRender, browserForRendering, discardPdfBrowser } = await import("../../local-pdf-browser");
  const deadline = AbortSignal.timeout(PDF_RENDER_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  if (signal.aborted) throw localPdfRenderAbortError(signal);
  // A cancelled waiter has no browser to discard. The active reader still owns it.
  const release = await reservePdfRender(signal).catch(error => {
    if (signal.aborted) throw localPdfRenderAbortError(signal);
    throw error;
  });
  let context: import("playwright").BrowserContext | null = null;
  try {
    const browser = await browserForRendering(signal);
    signal.throwIfAborted();
    if (!browser.isConnected?.() || !browser.newContext) throw new Error("Local PDF browser disconnected.");
    context = await waitForScanOperationV3(
      browser.newContext({ javaScriptEnabled: false, offline: true }), signal, late => late.close()
    );
    signal.throwIfAborted();
    const page = await waitForScanOperationV3(context.newPage(), signal, late => late.close());
    signal.throwIfAborted();
    await waitForScanOperationV3(page.route("**/*", route => route.abort("blockedbyclient")), signal);
    signal.throwIfAborted();
    await waitForScanOperationV3(page.setContent(html, { waitUntil: "load", timeout: 15_000 }), signal);
    signal.throwIfAborted();
    const pdf = await waitForScanOperationV3(page.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      outline: true,
      tagged: true
    }), signal);
    if (pdf.byteLength === 0 || pdf.byteLength > REPORT_PDF_MAX_BYTES) {
      throw new Error(`Local PDF renderer produced an invalid payload size (${pdf.byteLength} bytes).`);
    }
    return new Uint8Array(pdf);
  } catch (error) {
    discardPdfBrowser();
    if (signal.aborted) throw localPdfRenderAbortError(signal);
    throw renderFailure(error);
  } finally {
    release();
    void context?.close().catch(() => {});
  }
}
