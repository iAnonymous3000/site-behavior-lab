/**
 * Decoupled PDF rendering for Site Behavior Lab v3.
 *
 * Project redacted reports into self-contained print HTML. Render through
 * Cloudflare Browser Rendering or the bounded local browser. Permanent PDFs
 * are cached by renderer version, report ID and digest.
 */

import { incompleteTypingNoticeV3, typingEvidenceV3, typingScopeV3 } from "../typing-evidence";
import { describeVisitComparisonsV3, renderVisitComparisonsHtmlV3 } from "../comparison-presentation";
import { readerNoticesV3 } from "../reader-notices";
import { toPublicScanReportV3 } from "../public-report";
import { snapshotRedactedReportV3, storedReportV3Digest } from "../redaction";
import { describeConsentEvidenceV3, describeUnknownStorageSizesV3, policyExcerptsV3 } from "../report-evidence";
import { armCountDisplayV3, countProbeStatusV3, formatEntityCountsV3 } from "../count-format";
import { UNCONFIRMED_DELIVERY_NOTE_V3 } from "../summary-evidence";
import {
  beaconDisplayNamesV3,
  beaconEndpointModeLabelV3,
  formatLoadOutcomeV3,
  formatProbeNameV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  hasTransmissionWithoutReadbackV3,
  type ScanReportV3
} from "../schema";
import { pdfBlobKeyV3, type BlobStoreV3 } from "../storage/blob-store";

export type CloudflareBrowserRenderingConfig = {
  accountId: string;
  apiToken: string;
  endpointBase?: string;
};

export type RenderPdfOptionsV3 = {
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
  source: "r2-cache" | "cloudflare-browser-rendering" | "local-fallback";
};

/**
 * Render a self-contained, strict-CSP, XSS-escaped print HTML document for a
 * `ScanReportV3` suitable for Cloudflare Browser Rendering or browser print.
 */
export function renderReportV3PrintHtml(rawReport: ScanReportV3): string {
  return printHtml(snapshotRedactedReportV3(rawReport));
}

function printHtml({ canonical, digest }: ReturnType<typeof snapshotRedactedReportV3>): string {
  const source = JSON.parse(canonical) as ScanReportV3;
  // Bind the exact JSON API representation separately from the redacted
  // evidence behind the cache key. Display-only qualifications are neither.
  const publicDigest = storedReportV3Digest(toPublicScanReportV3(source));
  const report = toPublicScanReportV3(source, "display");
  const arm = report.leadArm;
  const s = arm.summary;
  const computedHighlights = report.highlights;
  const comparison = describeVisitComparisonsV3(report);
  const storageNote = describeUnknownStorageSizesV3(arm, report.provenance.scannerVersion);
  const excerpts = policyExcerptsV3(arm);

  const highlightRows = computedHighlights
    .map(
      (h) =>
        `<li class="hl"><strong>${esc(h.title)}</strong><div>${esc(h.detail)}</div></li>`
    )
    .join("");

  const network = armCountDisplayV3(arm, "network");
  const entityCounts = formatEntityCountsV3(arm);
  const entityRows = s.topEntities
    .map(
      (e) =>
        `<tr><td>${esc(e.entity)}</td><td>${esc(e.parentOrg)}</td><td>${esc(e.category)}</td><td class="num">${esc(network.format(e.requests))}</td><td class="num">${esc(network.format(e.domains))}</td></tr>`
    )
    .join("");

  const beaconRows = report.leadArm.beacons
    .map((b) => {
      const contactIds = getContactIdentifierCategoriesV3(b.identifierCategories);
      const endpointMode = beaconEndpointModeLabelV3(b);
      return `<tr><td>${esc(beaconDisplayNamesV3(b).platform)}</td><td>${esc(b.endpointHost)}</td><td>${esc(endpointMode)}</td><td>${esc(b.events.join(", "))}</td><td>${esc(contactIds.join(", ") || "none")}</td></tr>`;
    })
    .join("");

  const banner = report.leadArm.consent.banner;
  const consentComplete = arm.loadOutcome === "ok" && arm.probes.consent.status === "complete";
  const consentPartial = arm.probes.consent.status === "partial";
  // A late arm deadline marks a consent check that ran as partial; say why.
  const consentDeadline = consentPartial && arm.probes.consent.reason === "arm-deadline-exceeded";
  const consentCardValue = banner.detected
    ? (banner.cmp ?? "Consent control detected")
    : consentComplete
      ? "None detected"
      : consentPartial
        ? "Incomplete"
        : "Not run";
  const consentControlsLine = banner.detected
    ? `Consent controls (${banner.cmp ?? "unidentified control"}): accept control ${banner.hasFirstLayerAccept ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"}, reject control ${banner.hasFirstLayerReject ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"}, settings entry ${banner.hasSettingsEntry ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"}.`
    : consentComplete
      ? "Consent controls: none detected by this scanner."
      : consentDeadline
        ? `Consent controls: ${formatProbeReasonV3("arm-deadline-exceeded")}.`
        : consentPartial
          ? "Consent controls: the consent check did not finish during this visit."
          : "Consent controls: the consent check did not run during this visit.";

  const ks = report.leadArm.keystrokes;
  const ksProbe = report.leadArm.probes.keystrokes;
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

  const nonCompleteProbes = Object.entries(report.leadArm.probes)
    .filter((entry): entry is [string, NonNullable<(typeof entry)[1]>] => Boolean(entry[1]) && countProbeStatusV3(entry[1]) !== "complete")
    .map(([name, p]) => {
      const reasonText = formatProbeReasonV3(p.reason);
      return `<li>${esc(formatProbeNameV3(name))}: <strong>${esc(countProbeStatusV3(p) ?? "unknown")}</strong>${reasonText ? ` (${esc(reasonText)})` : ""}${p.omittedCount ? `, ${p.omittedCount} omitted` : ""}</li>`;
    })
    .join("");

  const lists = armCountDisplayV3(arm, "adblockLists");
  const cookies = armCountDisplayV3(arm, "cookies");
  const thirdPartyDomainsLabel = network.format(s.thirdPartyDomains);
  const requestsLabel = network.label ?? `${lists.format(s.trackingRequests)} / ${network.format(s.totalRequests)}`;
  const cookiesLabel = cookies.label ?? `${cookies.format(s.cookiesTotal)} (${cookies.format(s.longLivedCookies)} >30d)`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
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
  tr, li.hl, .comparisons, .coverage { break-inside: avoid; }
  .comparisons li { margin-bottom: 4px; }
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
    <div class="meta">${comparison.rows.length ? "Baseline visit" : esc(comparison.summary)} · ${esc(comparison.baseline.description)}</div>
    ${comparison.rows.length ? "" : `<div class="meta">${esc(comparison.baseline.gpcEvidence)}</div>`}
  </header>${readerNoticesV3(report).map(note => `<p>${esc(note)}</p>`).join("")}

  <section class="grid">
    <div class="card"><div class="val">${esc(thirdPartyDomainsLabel)}</div><div class="lbl">Third-Party Domains</div></div>
    <div class="card"><div class="val">${esc(requestsLabel)}</div><div class="lbl">Tracking / Total Req</div></div>
    <div class="card"><div class="val">${esc(cookiesLabel)}</div><div class="lbl">Cookies</div></div>
    <div class="card"><div class="val">${esc(consentCardValue)}</div><div class="lbl">Consent Controls</div></div>
  </section>${comparison.baseline.deliveryUnconfirmed ? `<p>${esc(UNCONFIRMED_DELIVERY_NOTE_V3)}</p>` : ""}

  <h2>Key Observed Behaviors</h2>
  <ul class="hl-list">${highlightRows || "<li>No elevated behavioral signals observed.</li>"}</ul>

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

  ${excerpts.length ? `<h2>Policy excerpts</h2>
  <p>The scanner matched these passages in the policy page it read.</p>
  <ul>${excerpts.map((quote) => `<li>“${esc(quote)}”</li>`).join("")}</ul>` : ""}

  ${renderVisitComparisonsHtmlV3(comparison, esc)}

  <div class="coverage">
    <h2>${comparison.rows.length ? "Baseline " : ""}Check Coverage &amp; Measurement Scope</h2>
    <p>${esc(consentControlsLine)}${arm.consent.mode === "observe" ? "" : ` ${esc(describeConsentEvidenceV3(arm.consent))}`}</p>
    ${storageNote ? `<p>${esc(storageNote)}</p>` : ""}
    <p>${esc([keystrokeCoverageLine, typingScopeV3(arm)].filter(Boolean).join(" "))}</p>
    ${
      nonCompleteProbes
        ? `<ul>${nonCompleteProbes}</ul>`
        : `<p>All ${Object.keys(report.leadArm.probes).length} checks reported complete coverage for this visit.</p>`
    }

    <footer>
      Site Behavior Lab v3 (${esc(report.provenance.scannerVersion)}, commit ${esc(report.provenance.buildCommit)}).
      Public JSON. Canonical SHA-256: ${esc(publicDigest)}.
      Redacted source report. Canonical SHA-256: ${esc(digest)}.
      These hashes cover canonical JSON. File formatting can change the byte hash.
      The report omits cookie values, storage values and URL query strings.
    </footer>
  </div>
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
const cachedFlights = new WeakMap<BlobStoreV3, Map<string, PdfFlight>>();
const transientFlights = new Map<string, PdfFlight>();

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
    bytes.byteLength >= 5 &&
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
  const { cacheStore, onCacheMiss, signal } = options;
  if (signal?.aborted) throw new Error("PDF render aborted by caller.");
  if (!cacheStore) onCacheMiss?.();

  // Keep the immutable JSON already produced by hashing. Only a caller that
  // starts a render needs to parse it, even if the input changes during I/O.
  const snapshot = snapshotRedactedReportV3(input);
  const cacheKey = pdfBlobKeyV3(input.reportId, undefined, undefined, snapshot.digest);
  const flights = pdfFlights(cacheStore);
  const flight: PdfFlight = flights.get(cacheKey) ?? { users: 0 };
  flights.set(cacheKey, flight);
  flight.users++;
  const release = () => {
    if (--flight.users === 0) flights.delete(cacheKey);
  };
  try {
    if (cacheStore) {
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
      if (cached && isValidPdfBytes(cached)) return { pdf: cached, source: "r2-cache" };
      onCacheMiss?.();
      if (signal?.aborted) throw new Error("PDF render aborted by caller.");
      // The route retries a failed read or invalid bytes once after charging
      // this caller. A second failure must propagate before any write.
      if (cached !== null) {
        flight.retry ??= read();
        const retry = await waitForPdfTask(flight.retry, signal);
        if (retry && isValidPdfBytes(retry)) return { pdf: retry, source: "r2-cache" };
      }
    }
    if (signal?.aborted) throw new Error("PDF render aborted by caller.");
    if (!flight.render) {
      const html = printHtml(snapshot);
      // The fill owns a reference too, even after all callers disconnect.
      flight.users++;
      const renderOptions = { ...options, cacheStore };
      flight.render = Promise.resolve().then(() => renderPdf(html, cacheKey, renderOptions));
      void flight.render.then(release, release);
    }
    return waitForPdfTask(flight.render, signal);
  } finally {
    release();
  }
}

async function renderPdf(
  html: string,
  cacheKey: string,
  options: RenderPdfOptionsV3
): Promise<RenderPdfResultV3> {
  if (options.cloudflareBrowserRendering) {
    const cfg = options.cloudflareBrowserRendering;
    const base = (cfg.endpointBase ?? "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");
    const url = `${base}/accounts/${encodeURIComponent(cfg.accountId)}/browser-rendering/pdf`;
    const fetchFn = options.fetchImpl ?? fetch;

    const resp = await fetchFn(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cfg.apiToken}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        html,
        pdfOptions: {
          format: "a4",
          printBackground: true,
          preferCSSPageSize: true
        }
      }),
      signal: AbortSignal.timeout(PDF_RENDER_TIMEOUT_MS)
    });

    if (!resp.ok) {
      void resp.body?.cancel().catch(() => {});
      throw new Error(`Cloudflare Browser Rendering PDF failed with HTTP ${resp.status}`);
    }
    const contentType = (resp.headers.get("content-type") ?? "").toLowerCase();
    const pdf = new Uint8Array(await resp.arrayBuffer());
    if ((contentType && !contentType.includes("application/pdf")) || !isValidPdfBytes(pdf)) {
      throw new Error("Cloudflare Browser Rendering returned an invalid non-PDF payload");
    }
    if (options.cacheStore) {
      await options.cacheStore.putBinary(cacheKey, pdf, "application/pdf").catch(() => {});
    }
    return { pdf, source: "cloudflare-browser-rendering" };
  }

  if (options.localHtmlToPdf) {
    // The render runs to completion under its own deadline, so a caller
    // that leaves neither fails the others nor loses the cache fill.
    const deadline = options.renderDeadline?.() ?? AbortSignal.timeout(PDF_RENDER_TIMEOUT_MS);
    const pdf = await options.localHtmlToPdf(html, { signal: deadline });
    if (!isValidPdfBytes(pdf)) {
      throw new Error("Local PDF renderer returned an invalid non-PDF payload");
    }
    if (options.cacheStore) {
      await options.cacheStore.putBinary(cacheKey, pdf, "application/pdf").catch(() => {});
    }
    return { pdf, source: "local-fallback" };
  }

  throw new Error("No PDF renderer configured (configure Cloudflare Browser Rendering or localHtmlToPdf fallback)");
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

const LOCAL_PDF_IDLE_SHUTDOWN_MS = 60_000;
const LOCAL_PDF_MAX_BYTES = 24 * 1024 * 1024;
let localPdfActive = 0;
let localPdfBrowserPromise: Promise<import("playwright").Browser> | null = null;
let localPdfIdleTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleLocalPdfBrowserShutdown(): void {
  if (localPdfIdleTimer) clearTimeout(localPdfIdleTimer);
  localPdfIdleTimer = setTimeout(() => {
    localPdfIdleTimer = null;
    if (localPdfActive > 0) return;
    const p = localPdfBrowserPromise;
    localPdfBrowserPromise = null;
    void p?.then((b) => b.close()).catch(() => {});
  }, LOCAL_PDF_IDLE_SHUTDOWN_MS);
  localPdfIdleTimer.unref?.();
}

/** A deadline (AbortSignal.timeout) aborts with a TimeoutError; say so rather than blame a caller. */
function localPdfRenderAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof DOMException && reason.name === "TimeoutError"
    ? new Error("Local PDF render timed out.")
    : new Error("PDF render aborted by caller.");
}

/** Launch, context, page and route run before the render race, so check the signal after each. */
function throwIfLocalPdfRenderAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw localPdfRenderAbortError(signal);
}

export async function renderHtmlToPdfLocallyV3(
  html: string,
  options: { signal?: AbortSignal } = {}
): Promise<Uint8Array> {
  throwIfLocalPdfRenderAborted(options.signal);
  if (localPdfActive >= 1) {
    throw new Error("Local PDF renderer busy; retry shortly or append ?format=html.");
  }
  localPdfActive += 1;
  if (localPdfIdleTimer) {
    clearTimeout(localPdfIdleTimer);
    localPdfIdleTimer = null;
  }

  let context: import("playwright").BrowserContext | null = null;
  try {
    const [{ chromium }, { chromiumSandboxEnabled }, { browserProcessEnvironment }] = await Promise.all([
      import("playwright"),
      import("../../chromium-sandbox"),
      import("../../browser-process-env")
    ]);
    throwIfLocalPdfRenderAborted(options.signal);

    if (!localPdfBrowserPromise) {
      localPdfBrowserPromise = chromium.launch({
        headless: true,
        chromiumSandbox: chromiumSandboxEnabled(),
        env: browserProcessEnvironment(),
        args: ["--disable-background-networking", "--disable-sync", "--metrics-recording-only"]
      });
      localPdfBrowserPromise.catch(() => {
        localPdfBrowserPromise = null;
      });
    }
    const browser = await localPdfBrowserPromise;
    throwIfLocalPdfRenderAborted(options.signal);
    if (!browser.isConnected()) {
      localPdfBrowserPromise = null;
      throw new Error("Local PDF browser disconnected.");
    }

    // Assigned before the check, so the finally below closes a context that
    // arrives after the deadline.
    context = await browser.newContext({ javaScriptEnabled: false, offline: true });
    throwIfLocalPdfRenderAborted(options.signal);
    const page = await context.newPage();
    throwIfLocalPdfRenderAborted(options.signal);
    await page.route("**/*", (route) => route.abort("blockedbyclient"));
    throwIfLocalPdfRenderAborted(options.signal);

    const renderPromise = (async () => {
      await page.setContent(html, { waitUntil: "load", timeout: 15_000 });
      const pdf = await page.pdf({
        format: "A4",
        printBackground: true,
        preferCSSPageSize: true,
        outline: true,
        tagged: true
      });
      if (pdf.byteLength === 0 || pdf.byteLength > LOCAL_PDF_MAX_BYTES) {
        throw new Error(`Local PDF renderer produced an invalid payload size (${pdf.byteLength} bytes).`);
      }
      return new Uint8Array(pdf);
    })();

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        renderPromise,
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error("Local PDF render timed out.")), PDF_RENDER_TIMEOUT_MS);
        }),
        ...(options.signal
          ? [
              new Promise<never>((_, reject) => {
                onAbort = () => reject(localPdfRenderAbortError(options.signal!));
                if (options.signal!.aborted) onAbort();
                else options.signal!.addEventListener("abort", onAbort, { once: true });
              })
            ]
          : [])
      ]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (onAbort && options.signal) options.signal.removeEventListener("abort", onAbort);
    }
  } finally {
    localPdfActive -= 1;
    if (localPdfActive === 0) scheduleLocalPdfBrowserShutdown();
    void context?.close().catch(() => {});
  }
}
