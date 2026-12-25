import { NextResponse } from "next/server";
import { pdfFailureHeaders } from "@/lib/report-pdf-limits";
import { ReportPdfBusyError, ReportPdfUnavailableError } from "@/lib/report-pdf-unavailable";
import { toPublicError } from "@/lib/public-errors";
import {
  assertReportPdfRateLimit,
  assertReportReadRateLimit,
  clientKeyFromRequest
} from "@/lib/scan-limits";
import {
  renderHtmlToPdfLocallyV3,
  renderReportV3Pdf,
  renderReportV3PrintHtml
} from "@/lib/v3/pdf/browser-rendering-pdf";
import { isReportLiveV3 } from "@/lib/v3/report-expiry";
import {
  getV3RuntimeContext,
  loadServableReportV3,
  reportResponseCacheControlV3
} from "@/lib/v3/runtime/store-context";
import { V3_REPORT_ID_RE } from "@/lib/v3/storage/blob-store";
import { corsPreflight, withScanCors } from "../../../../cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request): Response {
  return corsPreflight(request);
}

function reportNotFound(): Response {
  return NextResponse.json(
    { ok: false, error: "Report not found." },
    { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } }
  );
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  return withScanCors(request, await handleReportPdfV3(request, context));
}

async function handleReportPdfV3(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  let loadingReport = false;
  try {
    const clientKey = clientKeyFromRequest(request);
    const url = new URL(request.url);
    const isHtmlPreview = url.searchParams.get("format") === "html";
    // Charge only the read budget up front; never burn the tighter PDF render
    // quota on malformed IDs, 404s, expired reports, or cached PDFs.
    assertReportReadRateLimit(clientKey);

    const { id } = await context.params;
    if (!V3_REPORT_ID_RE.test(id)) {
      return NextResponse.json(
        { ok: false, error: "Invalid v3 report ID." },
        { status: 400, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } }
      );
    }

    loadingReport = true;
    const ctx = await getV3RuntimeContext();
    const servable = await loadServableReportV3(ctx, id);
    loadingReport = false;
    if (!servable || !isReportLiveV3(servable.expiresAt, Date.now())) return reportNotFound();

    const { report, visibility, expiresAt } = servable;
    // Persistently cache PDFs only for permanent corpus reports so a process
    // exit or late render completion can never orphan a finite-expiry PDF.
    const canCachePdfPersistently = visibility === "corpus" && expiresAt === null;

    const availability = canCachePdfPersistently || expiresAt !== null ? { expiresAt } : {};
    if (isHtmlPreview) {
      // Pass the stored report so `renderReportV3PrintHtml` projects the body through
      // `toPublicScanReportV3` and prints both public and source identities.
      const html = renderReportV3PrintHtml(report, availability);
      const nowMs = Date.now();
      if (!isReportLiveV3(expiresAt, nowMs)) return reportNotFound();
      return new NextResponse(html, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none';",
          "cache-control": reportResponseCacheControlV3(visibility, expiresAt, 300, nowMs),
          "x-content-type-options": "nosniff",
          "x-robots-tag": "noindex, noarchive"
        }
      });
    }

    const { pdf, source } = await renderReportV3Pdf(report, {
      ...availability,
      cacheStore: canCachePdfPersistently ? ctx.blobStore : undefined,
      onCacheMiss: () => assertReportPdfRateLimit(clientKey),
      cloudflareBrowserRendering: ctx.browserRendering,
      // The renderer gets the shared render's own deadline. This request's
      // signal ends only this request's wait.
      localHtmlToPdf: renderHtmlToPdfLocallyV3,
      signal: request.signal
    });

    const responseNowMs = Date.now();
    if (!isReportLiveV3(expiresAt, responseNowMs)) return reportNotFound();

    const safeDomain = report.canonicalDomain.replace(/[^a-z0-9.-]/gi, "_").slice(0, 120);
    return new NextResponse(Buffer.from(pdf), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-length": String(pdf.byteLength),
        "content-disposition": `inline; filename="site-behavior-lab-${safeDomain}-${report.reportId}.pdf"`,
        "x-sbl-pdf-source": source,
        "x-content-type-options": "nosniff",
        "cache-control": reportResponseCacheControlV3(visibility, expiresAt, 3600, responseNowMs),
        "x-robots-tag": "noindex, noarchive"
      }
    });
  } catch (error) {
    if (request.signal.aborted) {
      return NextResponse.json(
        { ok: false, error: "The request ended before the PDF finished." },
        { status: 499, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } }
      );
    }
    if (error instanceof ReportPdfUnavailableError && error.status === 503) {
      return NextResponse.json(
        {
          ok: false,
          error: "The PDF renderer is temporarily unavailable. Retry shortly or append ?format=html for printable HTML."
        },
        {
          status: 503,
          headers: {
            ...pdfFailureHeaders(error instanceof ReportPdfBusyError ? "renderer-busy" : "renderer"),
            "cache-control": "no-store", "retry-after": "10", "x-content-type-options": "nosniff"
          }
        }
      );
    }
    const publicError = toPublicError(error);
    const headers: Record<string, string> = {
      ...(loadingReport && publicError.status === 503 ? pdfFailureHeaders("report-load") : {}),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    };
    if (publicError.status === 429) headers["retry-after"] = "60";
    return NextResponse.json({ ok: false, error: publicError.message }, { status: publicError.status, headers });
  }
}
