import { NextResponse } from "next/server";
import { toPublicError } from "@/lib/public-errors";
import { assertReportReadRateLimit, clientKeyFromRequest } from "@/lib/scan-limits";
import { isReportLiveV3 } from "@/lib/v3/report-expiry";
import { getV3RuntimeContext, loadServableReportV3 } from "@/lib/v3/runtime/store-context";
import { compareReportViewsV3, publicDiffV3 } from "@/lib/v3/runtime/public-diff";
import { V3_REPORT_ID_RE } from "@/lib/v3/storage/blob-store";
import { corsPreflight, withScanCors } from "../../../cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request): Response {
  return corsPreflight(request);
}

export async function GET(request: Request): Promise<Response> {
  const response = await handleDiffGet(request);
  response.headers.set("cache-control", response.ok ? "private, no-store" : "no-store");
  return withScanCors(request, response);
}

function diffNotFound(): Response {
  return NextResponse.json(
    { ok: false, error: "One or both reports were not found." },
    { status: 404, headers: { "x-content-type-options": "nosniff" } }
  );
}

async function handleDiffGet(request: Request): Promise<Response> {
  try {
    assertReportReadRateLimit(clientKeyFromRequest(request));
    const params = new URL(request.url).searchParams;
    const previousId = params.get("previous")?.trim() ?? "";
    const currentId = params.get("current")?.trim() ?? "";

    if (!V3_REPORT_ID_RE.test(previousId) || !V3_REPORT_ID_RE.test(currentId)) {
      return NextResponse.json(
        { ok: false, error: "Both previous and current must be valid v3 report IDs." },
        { status: 400 }
      );
    }

    const ctx = await getV3RuntimeContext();
    const now = Date.now();
    const [previous, current] = await Promise.all([
      loadServableReportV3(ctx, previousId, now),
      loadServableReportV3(ctx, currentId, now)
    ]);
    if (!previous || !current) return diffNotFound();

    const diff = publicDiffV3(compareReportViewsV3(previous.report, current.report));
    const response = NextResponse.json(
      {
        ok: true,
        comparability: diff.comparability,
        diff
      },
      { headers: { "x-content-type-options": "nosniff", "cache-control": "private, no-store" } }
    );
    // Either share can expire while reading its peer or serializing the diff.
    const responseNow = Date.now();
    if ([previous, current].some(({ expiresAt }) => !isReportLiveV3(expiresAt, responseNow))) {
      return diffNotFound();
    }
    return response;
  } catch (error) {
    const publicError = toPublicError(error);
    const headers: Record<string, string> = { "x-content-type-options": "nosniff" };
    if (publicError.status === 429) headers["retry-after"] = "60";
    return NextResponse.json({ ok: false, error: publicError.message }, { status: publicError.status, headers });
  }
}
