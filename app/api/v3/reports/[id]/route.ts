import { NextResponse } from "next/server";
import { toPublicError } from "@/lib/public-errors";
import { assertReportReadRateLimit, clientKeyFromRequest } from "@/lib/scan-limits";
import { toPublicScanReportV3 } from "@/lib/v3/public-report";
import { sha256Hex } from "@/lib/sha256";
import { findingsV3 } from "@/lib/v3/findings";
import { isReportLiveV3 } from "@/lib/v3/report-expiry";
import {
  getV3RuntimeContext,
  loadServableReportV3,
  reportResponseCacheControlV3
} from "@/lib/v3/runtime/store-context";
import { V3_REPORT_ID_RE } from "@/lib/v3/storage/blob-store";
import { corsPreflight, withScanCors } from "../../../cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request): Response {
  return corsPreflight(request);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  return withScanCors(request, await handleGetReportV3(request, context));
}

async function handleGetReportV3(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  try {
    assertReportReadRateLimit(clientKeyFromRequest(request));
    const { id } = await context.params;
    if (!V3_REPORT_ID_RE.test(id)) {
      return NextResponse.json(
        { ok: false, error: "Invalid v3 report ID." },
        { status: 400, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } }
      );
    }

    const ctx = await getV3RuntimeContext();
    const servable = await loadServableReportV3(ctx, id);
    // Project and serialize before sampling the deadline for the response.
    const findings = new URL(request.url).searchParams.get("view") === "findings";
    const source = servable && toPublicScanReportV3(servable.report);
    const json = source && JSON.stringify(source);
    const body = findings && source && json
      ? JSON.stringify({ sourceSha256: sha256Hex(json), root: "", ...findingsV3(toPublicScanReportV3(source, "display")) })
      : json;
    const nowMs = Date.now();
    if (!servable || !isReportLiveV3(servable.expiresAt, nowMs)) {
      return NextResponse.json(
        { ok: false, error: "Report not found." },
        { status: 404, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } }
      );
    }

    const cacheControl = reportResponseCacheControlV3(servable.visibility, servable.expiresAt, 300, nowMs);

    return new NextResponse(body, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "link": findings
          ? `</api/v3/reports/${id}>; rel="describes"; type="application/json"`
          : '<?view=findings>; rel="describedby"; type="application/json"',
        "cache-control": cacheControl,
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex, noarchive"
      }
    });
  } catch (error) {
    const publicError = toPublicError(error);
    const headers: Record<string, string> = {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    };
    if (publicError.status === 429) headers["retry-after"] = "60";
    return NextResponse.json({ ok: false, error: publicError.message }, { status: publicError.status, headers });
  }
}
