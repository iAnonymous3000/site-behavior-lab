import { publicLibraryOrigin, siteBaseUrl } from "./site-url";
import {
  browserForRendering, retirePdfBrowser, reservePdfRender, ReportPdfUnavailableError,
  type RenderBrowser, type RenderPage
} from "./local-pdf-browser";
export { ReportPdfUnavailableError, seedRenderBrowserForTests, memoizedRenderBrowserForTests } from "./local-pdf-browser";
import { REPORT_PDF_MAX_BYTES } from "./report-pdf-limits";
import { REPORT_ID_PATTERN } from "./report-validation";
import { withScannerOperationDeadline } from "./scanner-resource-lifecycle";
import { waitForScanOperationV3 } from "./v3/scanner/wait-for-operation";

/**
 * Render one report's printable page to PDF, inside the container.
 *
 * The printable route already server-renders the complete evidence with the
 * evidence footer, the wire digest, the approved use boundary and the standing
 * caveat. This turns that exact page into a file, so the PDF and the printed
 * page carry the same content from the same stylesheet: there is no second
 * renderer and no second set of copy. Not the same BYTES as a browser's own
 * print output, though: Chromium's print dialog defaults to adding its own
 * header and footer and to fitting the page, neither of which a programmatic
 * render does.
 *
 * SSRF is the obvious hazard in "server fetches a URL and renders it", so no
 * URL is ever accepted. The only input is a report id, it must match
 * REPORT_ID_PATTERN before anything is launched, and the navigation target is
 * assembled here from a loopback host and the app's own port. A caller cannot
 * influence the scheme, host, port or path shape.
 *
 * Chromium is deliberately NOT the scanner's shared browser. Scanning is the
 * product; a burst of PDF requests must not contend for the instance that
 * serves it, and a crash in one must not take the other down. This keeps its
 * own lazily-created instance behind a cap derived from the scan cap, so the
 * blast radius of the feature is bounded to itself.
 *
 * The renderer still gets the scanner's child-environment allowlist. It loads
 * our own page, but that page paints strings the scanned site controlled
 * (request URLs, cookie names, storage keys), so it must not inherit R2
 * credentials, Turnstile secrets or scan tokens either.
 */

// The ceiling lives in its own import-free module because the container smoke
// bounds the response with the same number and cannot load this file without
// loading Playwright. Re-exported so this module stays the one import path for
// everything about rendering a report to PDF.
export { REPORT_PDF_MAX_BYTES };

/**
 * Whole-render deadline: navigation, settle and PDF write.
 *
 * Measured against a production build, the largest committed report (a 1.00 MB
 * wire) took 1,361ms to reach networkidle and 611ms to write, 1,972ms end to
 * end. This sits an order of magnitude above that, because the container is
 * slower and may be rendering while a scan holds its own Chromium, and because
 * the bound exists to catch a WEDGED renderer rather than a slow one.
 */
const RENDER_TIMEOUT_MS = 45_000;
/**
 * How long a failed render's page gets to close before the browser is condemned.
 *
 * Short on purpose: this only distinguishes "the page is reclaimable" from "the
 * page is stuck", and it runs detached so it never delays the render slot.
 */
const PAGE_CLOSE_TIMEOUT_MS = 2_000;

/** The app's own loopback origin. Never a caller-supplied value. */
function selfOrigin(): string {
  // `next start` in the container is pinned to 3000 (Dockerfile CMD and its
  // own HEALTHCHECK both hardcode it); PORT is honoured so a dev server on
  // another port still renders.
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ReportPdfUnavailableError("The server port is not configured for local rendering.", 500);
  }
  return `http://127.0.0.1:${port}`;
}

export function reportPdfFilename(id: string, domain: string): string {
  const safeDomain = domain.replace(/[^a-z0-9.-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `site-behavior-lab-${safeDomain || "report"}-${id}.pdf`;
}

/**
 * The size decision, as its own function so it can be exercised directly.
 *
 * A render that exceeds the ceiling is REFUSED, never clipped: a silently
 * truncated evidence PDF is worse than no PDF. An empty one is a renderer
 * fault.
 */
export function assertRenderedPdfWithinCeiling(byteLength: number): void {
  if (byteLength === 0) {
    throw new ReportPdfUnavailableError("The renderer produced an empty document.", 502);
  }
  if (byteLength > REPORT_PDF_MAX_BYTES) {
    throw new ReportPdfUnavailableError(
      "This report renders larger than the export ceiling; open the Printable version from the report and print that page instead.",
      413
    );
  }
}

/**
 * Render `/reports/<id>/print` to PDF bytes.
 *
 * Throws ReportPdfUnavailableError when the renderer is saturated, the page
 * does not answer, or the render misses its deadline; the caller maps that to a
 * status.
 */
export async function renderReportPdf(
  id: string,
  {
    signal,
    expectedWireSha256,
    browserForTests,
    renderTimeoutMsForTests,
    pageCloseTimeoutMsForTests
  }: {
    signal?: AbortSignal;
    expectedWireSha256?: string;
    /** Drives the render against a stub browser. Production never supplies this. */
    browserForTests?: RenderBrowser;
    /** Shortens only the render deadline, so a wedged render is testable. */
    renderTimeoutMsForTests?: number;
    /** Shortens only the page-reclaim deadline; production uses the constant. */
    pageCloseTimeoutMsForTests?: number;
  } = {}
): Promise<Uint8Array> {
  if (!REPORT_ID_PATTERN.test(id)) {
    throw new ReportPdfUnavailableError("Not a report id.", 400);
  }
  const release = reservePdfRender();
  const renderTimeoutMs = renderTimeoutMsForTests ?? RENDER_TIMEOUT_MS;
  let closePage: (() => void) | undefined;
  try {
    const browser = browserForTests ?? (await browserForRendering(signal));
    const reclaim = (opened: RenderPage) => {
      void withScannerOperationDeadline(() => opened.close(), {
        label: "Report PDF page close",
        timeoutMs: pageCloseTimeoutMsForTests ?? PAGE_CLOSE_TIMEOUT_MS
      }).catch(() => retirePdfBrowser(browser));
    };
    // ONE deadline over the whole render. Playwright issues page.pdf() with the
    // protocol's no-timeout option, so page.setDefaultTimeout cannot reach it:
    // without this bound a renderer wedged on layout never returns, the slot is
    // never released, and every later request gets a "retry shortly" that can
    // never succeed. page.close() has the same property, which is why it is
    // detached in the finally rather than awaited.
    return await withScannerOperationDeadline<Uint8Array>(
      async operationSignal => {
        operationSignal.throwIfAborted();
        const opened = await waitForScanOperationV3(browser.newPage(), operationSignal, reclaim);
        closePage = () => reclaim(opened);
        // Abortion can race the handoff between the promise and its owner.
        if (operationSignal.aborted) {
          closePage();
          closePage = undefined;
          operationSignal.throwIfAborted();
        }
        opened.setDefaultTimeout(renderTimeoutMs);

        const query = expectedWireSha256 ? `?sha256=${encodeURIComponent(expectedWireSha256)}` : "";
        const response = await opened.goto(`${selfOrigin()}/reports/${id}/print${query}`, {
          // NOT "load". The findings board resolves its severity basis from a
          // client-side corpus fetch, and a document captured at `load` states
          // "fixed reference thresholds, not measured population percentiles"
          // where the settled page states the measured-percentile basis. A
          // printed exhibit that qualifies its own conclusions differently from
          // the page it claims to be is the failure this route exists to
          // prevent, so the render waits for the page to go quiet.
          waitUntil: "networkidle",
          timeout: renderTimeoutMs
        });
        operationSignal.throwIfAborted();
        if (!response || !response.ok()) {
          throw new ReportPdfUnavailableError(
            `The printable page answered ${response?.status() ?? "no response"}.`,
            response?.status() === 404 ? 404 : 502
          );
        }

        // Only navigation is loopback. Links carried out of the renderer must
        // resolve for a recipient on another computer, including evidence filters.
        await opened.evaluate(async ({ libraryOrigin, reportUrl }) => {
          while (document.documentElement.dataset.reportPrintReady !== "true") {
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          for (const anchor of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
            const href = anchor.getAttribute("href")!;
            if (href.startsWith("#evidence=")) anchor.href = reportUrl + href;
            else if (href.startsWith("/") && !href.startsWith("//")) anchor.href = new URL(href, libraryOrigin).href;
          }
          // Hydration, fonts and image decoding must finish before pagination.
          return document.fonts.ready.then(() => undefined);
        }, { libraryOrigin: publicLibraryOrigin(), reportUrl: `${siteBaseUrl()}/reports/${id}/` });

        // The page's own print stylesheet owns pagination, margins and what is
        // hidden: app/globals.css declares `@page { size: letter; margin: 14mm 12mm }`
        // and preferCSSPageSize makes that rule win. `format` is only the
        // fallback if that rule is ever removed, and it names the same paper so
        // the two cannot disagree.
        operationSignal.throwIfAborted();
        const pdf = await opened.pdf({
          format: "Letter",
          printBackground: false,
          preferCSSPageSize: true,
          // A 34-page evidence document with no bookmarks is navigated by
          // scrolling, which is how a reader misses the interpretation limits
          // that sit between the summary and the tables. Chromium builds the
          // outline from the document's own heading structure, so the sections
          // the print route already emits become jump targets.
          outline: true,
          // Tagged output carries the reading order and table structure a
          // screen reader needs. An untagged PDF of an accessibility-conscious
          // report is a contradiction, and this project treats WCAG contrast
          // and focus as product requirements on screen already.
          tagged: true
        });
        assertRenderedPdfWithinCeiling(pdf.byteLength);
        return pdf;
      },
      {
        label: "Report PDF render",
        timeoutMs: renderTimeoutMs,
        signal,
        createTimeoutError: () =>
          new ReportPdfUnavailableError(
            "This report took too long to render; open the Printable version from the report and print that page instead.",
            504
          )
      }
    ).catch((error: unknown) => {
      // If Chromium never produced a page, there is no handle to reclaim.
      // Stop reusing that launch on our own deadline. A caller cancellation
      // alone says nothing about browser health.
      if (!closePage && !signal?.aborted && error instanceof ReportPdfUnavailableError && error.status === 504) {
        retirePdfBrowser(browser);
      }
      throw error;
    });
  } finally {
    // Release the slot FIRST and unconditionally. page.close() is unbounded in
    // Playwright, so awaiting it here would put an unbounded operation on the
    // path that frees the only render slot.
    release();
    closePage?.();
  }
}
