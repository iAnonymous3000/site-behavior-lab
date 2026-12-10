/**
 * Decoupled PDF rendering for Site Behavior Lab v3.
 *
 * Replaces the in-container second Chromium instance (1-slot 503 wall) with:
 *  1. Pure trusted HTML rendering from a redacted `ScanReportV3` (strict CSP,
 *     zero external network loads, HTML-escaped values).
 *  2. Cloudflare Browser Rendering REST API (`/browser-rendering/pdf`) offload
 *     so PDF exports consume zero scanner-container RAM.
 *  3. R2 caching (`v3/pdfs/{reportId}.pdf`) so repeat downloads are instant O(1)
 *     object reads.
 */

import { toPublicScanReportV3 } from "../public-report";
import { reportV3Digest } from "../redaction";
import {
  canCompareArmsV3,
  formatCountWithCoverageV3,
  isPartialNetworkCoverageV3,
  isVisitMeasuredV3
} from "../scanner/summary";
import {
  beaconEndpointModeLabelV3,
  formatLoadOutcomeV3,
  formatProbeNameV3,
  formatProbeReasonV3,
  getContactIdentifierCategoriesV3,
  isAdblockListsUnavailableV3,
  isConsentClickTimeUnavailableV3,
  type ScanReportV3
} from "../schema";
import { reportPdfBlobKeyV3, type BlobStoreV3 } from "../storage/blob-store";

export type CloudflareBrowserRenderingConfig = {
  accountId: string;
  apiToken: string;
  endpointBase?: string;
};

export type RenderPdfOptionsV3 = {
  cacheStore?: BlobStoreV3;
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
  const report = toPublicScanReportV3(rawReport);
  const arm = report.leadArm;
  const s = arm.summary;
  const digest = reportV3Digest(rawReport);
  const computedHighlights = report.highlights;
  const measured = isVisitMeasuredV3(arm);
  const partialNetwork = isPartialNetworkCoverageV3(arm);
  const partialCookies = arm.probes.cookies.status === "partial" || arm.loadOutcome === "timeout";
  const armById = new Map(report.comparisonArms.map((a) => [a.armId, a]));
  const comparableDeltas = report.comparisons.filter((c) => {
    const variant = armById.get(c.variantArmId);
    return variant ? canCompareArmsV3(arm, variant) : arm.loadOutcome === "ok" && arm.probes.network.status === "complete";
  });

  const highlightRows = computedHighlights
    .map(
      (h) =>
        `<li class="hl"><strong>${esc(h.title)}</strong><div>${esc(h.detail)}</div></li>`
    )
    .join("");

  const entityRows = s.topEntities
    .map(
      (e) =>
        `<tr><td>${esc(e.entity)}</td><td>${esc(e.parentOrg)}</td><td>${esc(e.category)}</td><td class="num">${e.requests}</td><td class="num">${e.domains}</td></tr>`
    )
    .join("");

  const beaconRows = report.leadArm.beacons
    .map((b) => {
      const contactIds = getContactIdentifierCategoriesV3(b.identifierCategories);
      const endpointMode = beaconEndpointModeLabelV3(b);
      return `<tr><td>${esc(b.platform)}</td><td>${esc(b.endpointHost)}</td><td>${endpointMode}</td><td>${esc(b.events.join(", "))}</td><td>${esc(contactIds.join(", ") || "none")}</td></tr>`;
    })
    .join("");

  const comparisonRows = comparableDeltas
    .map(
      (c) =>
        `<tr><td>${esc(c.axis)}</td><td class="num">${signed(c.requestsDelta)}</td><td class="num">${signed(c.thirdPartyDomainsDelta)}</td><td class="num">${c.cookiesDelta === null ? "Not comparable" : signed(c.cookiesDelta)}</td><td class="num">${c.shieldsBlockedCount}</td></tr>`
    )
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
  const consentClickTimeNote = isConsentClickTimeUnavailableV3(report.leadArm.consent)
    ? " The choice could not be verified because the click time could not be read."
    : "";
  const consentControlsLine = (banner.detected
    ? `Consent controls (${banner.cmp ?? "unidentified control"}): accept control ${banner.hasFirstLayerAccept ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"}, reject control ${banner.hasFirstLayerReject ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"}, settings entry ${banner.hasSettingsEntry ? "found" : consentComplete ? "not detected by this scanner" : "not checked completely"}.`
    : consentComplete
      ? "Consent controls: none detected by this scanner."
      : consentDeadline
        ? `Consent controls: ${formatProbeReasonV3("arm-deadline-exceeded")}.`
        : consentPartial
          ? "Consent controls: the consent check did not finish during this visit."
          : "Consent controls: the consent check did not run during this visit.") + consentClickTimeNote;

  const ks = report.leadArm.keystrokes;
  const ksProbe = report.leadArm.probes.keystrokes;
  const keystrokeCoverageLine =
    ksProbe.reason === "recorded-by-older-scanner"
      ? "The typing test: withheld (recorded by an older or unrecognized scanner version)."
      : ks.leaks.length > 0
      ? `The typing test: ${ks.fieldsTyped} ${ks.fieldsTyped === 1 ? "field" : "fields"} exercised; ${ks.leaks.length} pre-submission transmission(s) observed.`
      : ks.fieldsTyped === 0
        ? ksProbe.reason === "input-readback-failed"
          ? "The typing test: could not finish because the test values it typed did not stay in the form fields."
          : ksProbe.status === "partial" || ksProbe.status === "unavailable"
            ? // The test could not look for fields in full, so it has no count of eligible fields to state.
              `The typing test: ${ksProbe.status} (${formatProbeReasonV3(ksProbe.reason) ?? "incomplete"}); no field was exercised, so pre-submission transmission could not be tested.`
            : `The typing test: not exercised (0 eligible input fields, so pre-submission transmission could not be tested${ksProbe.reason && ksProbe.reason !== "no-eligible-input-fields" ? `, ${formatProbeReasonV3(ksProbe.reason)}` : ""}).`
        : ksProbe.status === "partial" || ksProbe.status === "unavailable"
          ? `The typing test: ${ksProbe.status} (${formatProbeReasonV3(ksProbe.reason) ?? "incomplete"}) across ${ks.fieldsTyped} ${ks.fieldsTyped === 1 ? "field" : "fields"}; no pre-submission transmission observed, but capture may be incomplete.`
          : `The typing test: complete (${ks.fieldsTyped} ${ks.fieldsTyped === 1 ? "field" : "fields"} exercised; no pre-submission transmission observed).`;

  const nonCompleteProbes = Object.entries(report.leadArm.probes)
    .filter((entry): entry is [string, NonNullable<(typeof entry)[1]>] => Boolean(entry[1]) && entry[1].status !== "complete")
    .map(([name, p]) => {
      const reasonText = formatProbeReasonV3(p.reason);
      return `<li>${esc(formatProbeNameV3(name))}: <strong>${esc(p.status)}</strong>${reasonText ? ` (${esc(reasonText)})` : ""}${p.omittedCount ? `, ${p.omittedCount} omitted` : ""}</li>`;
    })
    .join("");

  const adblockUnavailable = isAdblockListsUnavailableV3(arm);
  const thirdPartyDomainsLabel =
    arm.probes.network.status === "unavailable"
      ? "Unavailable"
      : !measured && arm.loadOutcome !== "timeout"
        ? "Not measured"
        : formatCountWithCoverageV3(s.thirdPartyDomains, partialNetwork);
  const requestsLabel =
    arm.probes.network.status === "unavailable"
      ? "Unavailable"
      : !measured && arm.loadOutcome !== "timeout"
        ? "Not measured"
        : adblockUnavailable
          ? `Unavailable / ${formatCountWithCoverageV3(s.totalRequests, partialNetwork)}`
          : `${formatCountWithCoverageV3(s.trackingRequests, partialNetwork)} / ${formatCountWithCoverageV3(s.totalRequests, partialNetwork)}`;
  const cookiesLabel =
    arm.probes.cookies.status === "unavailable"
      ? "Unavailable"
      : !measured && arm.loadOutcome !== "timeout"
        ? "Not measured"
        : `${formatCountWithCoverageV3(s.cookiesTotal, partialCookies)} (${formatCountWithCoverageV3(s.longLivedCookies, partialCookies)} >30d)`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
<title>Site Behavior Lab Report: ${esc(report.canonicalDomain)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; font-size: 11px; line-height: 1.45; margin: 0; }
  header { border-bottom: 2px solid #111827; padding-bottom: 10px; margin-bottom: 14px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .meta { color: #4b5563; font-size: 10px; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 12px 0; }
  .card { border: 1px solid #d1d5db; border-radius: 6px; padding: 8px; }
  .card .val { font-size: 16px; font-weight: 700; }
  .card .lbl { font-size: 9px; color: #6b7280; text-transform: uppercase; }
  h2 { font-size: 13px; margin: 14px 0 6px; border-bottom: 1px solid #e5e7eb; padding-bottom: 3px; }
  ul.hl-list { list-style: none; padding: 0; margin: 0; }
  li.hl { border-left: 3px solid #6b7280; padding: 6px 8px; margin-bottom: 6px; background: #f9fafb; }
  li.hl-critical { border-left-color: #dc2626; background: #fef2f2; }
  li.hl-high { border-left-color: #ea580c; background: #fff7ed; }
  li.hl-medium { border-left-color: #d97706; background: #fffbeb; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 10px; }
  th, td { border-bottom: 1px solid #e5e7eb; padding: 4px 6px; text-align: left; }
  th { background: #f3f4f6; font-weight: 600; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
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
  </header>

  <section class="grid">
    <div class="card"><div class="val">${esc(thirdPartyDomainsLabel)}</div><div class="lbl">Third-Party Domains</div></div>
    <div class="card"><div class="val">${esc(requestsLabel)}</div><div class="lbl">Tracking / Total Req</div></div>
    <div class="card"><div class="val">${esc(cookiesLabel)}</div><div class="lbl">Cookies</div></div>
    <div class="card"><div class="val">${esc(consentCardValue)}</div><div class="lbl">Consent Controls</div></div>
  </section>

  <h2>Key Observed Behaviors</h2>
  <ul class="hl-list">${highlightRows || "<li>No elevated behavioral signals observed.</li>"}</ul>

  ${
    entityRows
      ? `<h2>Top Entities &amp; Corporate Groups (${s.distinctEntities} entities / ${s.distinctParentOrgs} parent orgs)</h2>
  <table><thead><tr><th>Entity</th><th>Parent Org</th><th>Category</th><th class="num">Requests</th><th class="num">Domains</th></tr></thead><tbody>${entityRows}</tbody></table>`
      : ""
  }

  ${
    beaconRows
      ? `<h2>Decoded Beacons &amp; Server-Side Tagging</h2>
  <table><thead><tr><th>Platform</th><th>Endpoint Host</th><th>Endpoint Mode</th><th>Events</th><th>Contact-Data Fields</th></tr></thead><tbody>${beaconRows}</tbody></table>`
      : ""
  }

  ${
    comparisonRows
      ? `<h2>Intervention Comparisons (vs. Baseline)</h2>
  <table><thead><tr><th>Intervention</th><th class="num">Requests Δ</th><th class="num">3P Domains Δ</th><th class="num">Cookies Δ</th><th class="num">Shields Blocked</th></tr></thead><tbody>${comparisonRows}</tbody></table>`
      : ""
  }

  <h2>Check Coverage &amp; Measurement Scope</h2>
  <p>${esc(consentControlsLine)}</p>
  <p>${esc(keystrokeCoverageLine)}</p>
  ${
    nonCompleteProbes
      ? `<ul>${nonCompleteProbes}</ul>`
      : `<p>All ${Object.keys(report.leadArm.probes).length} checks reported complete coverage for this visit.</p>`
  }

  <footer>
    Site Behavior Lab v3 (${esc(report.provenance.scannerVersion)}, commit ${esc(report.provenance.buildCommit)}).
    Canonical SHA-256: ${esc(digest)}.
    Evidence reflects one controlled visit; cookie values, storage values, and query strings are never persisted.
  </footer>
</body>
</html>`;
}

const inFlightPdfRenders = new Map<string, Promise<RenderPdfResultV3>>();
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

/**
 * Render (or retrieve cached) PDF bytes for a `ScanReportV3`.
 * Order of execution:
 *  1. R2 cache (`v3/pdfs/{reportId}.pdf`) -> instant O(1) hit
 *  2. Single-flight deduplication across concurrent requests for the same reportId
 *  3. Cloudflare Browser Rendering `/browser-rendering/pdf` REST API -> offloads Chromium off container
 *  4. Optional `localHtmlToPdf` fallback for standalone self-hosting
 */
export async function renderReportV3Pdf(
  report: ScanReportV3,
  options: RenderPdfOptionsV3 = {}
): Promise<RenderPdfResultV3> {
  const cacheKey = reportPdfBlobKeyV3(report);

  if (options.cacheStore) {
    const cached = await options.cacheStore.getBinary(cacheKey);
    if (cached && isValidPdfBytes(cached)) {
      return { pdf: cached, source: "r2-cache" };
    }
  }

  const inflight = inFlightPdfRenders.get(cacheKey);
  if (inflight) return waitForSharedPdfRender(inflight, options.signal);
  if (options.signal?.aborted) throw new Error("PDF render aborted by caller.");

  const task = (async (): Promise<RenderPdfResultV3> => {
    const html = renderReportV3PrintHtml(report);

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
  })();

  inFlightPdfRenders.set(cacheKey, task);
  // The entry lives as long as the task, whoever is still waiting. The catch
  // keeps a task that fails after every caller left from rejecting unhandled.
  void task
    .finally(() => {
      if (inFlightPdfRenders.get(cacheKey) === task) inFlightPdfRenders.delete(cacheKey);
    })
    .catch(() => {});
  return waitForSharedPdfRender(task, options.signal);
}

/** One caller's wait on a shared render: its own abort ends the wait, not the render. */
function waitForSharedPdfRender(
  task: Promise<RenderPdfResultV3>,
  signal: AbortSignal | undefined
): Promise<RenderPdfResultV3> {
  if (!signal) return task;
  if (signal.aborted) return Promise.reject(new Error("PDF render aborted by caller."));
  return new Promise<RenderPdfResultV3>((resolve, reject) => {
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

function signed(n: number): string {
  if (n === 0) return "no change";
  return n > 0 ? `+${n}` : String(n);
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
