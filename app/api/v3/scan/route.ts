import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { assertScanAccess } from "@/lib/access-control";
import { assertJsonContentType, readRequestBodyWithinLimit, scanTokenCost } from "@/lib/edge-scan-gate";
import { PublicFacingError, PublicScanError, publicErrorBody, publicErrorHeaders, REPORT_PREPARATION_FAILED, toPublicError, VISIT_RETRY_WARNING, type ScanStage } from "@/lib/public-errors";
import {
  acquireScanSlot,
  assertRateLimit,
  clientKeyFromRequest,
  MAX_BODY_BYTES
} from "@/lib/scan-limits";
import { liveReportDigestV3, liveReportPathsV3 } from "@/lib/v3/live-response";
import { parseHostedScanPlan } from "@/lib/v3/hosted-scan-plan";
import { toPublicScanReportV3 } from "@/lib/v3/public-report";
import { redactScanReportV3 } from "@/lib/v3/redaction";
import {
  getV3RuntimeContext,
  maybePruneExpiredV3Reports,
  persistFreshReportV3
} from "@/lib/v3/runtime/store-context";
import { parseReportExpiryMsV3 } from "@/lib/v3/report-expiry";
import { latestShareExpiryMsV3, V3ShareCapacityError } from "@/lib/v3/share-retention";
import { dispatchScanV3 } from "@/lib/v3/runtime/worker-dispatch";
import { scanSiteV3 } from "@/lib/v3/scanner";
import { corsPreflight, withScanCors } from "../../cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request): Response {
  return corsPreflight(request);
}

export async function POST(request: Request): Promise<Response> {
  return withScanCors(request, await handleScanV3(request));
}

// A request owns its slot and its wait, while other requests can still need
// the shared runtime. Only use this for setup reads, never a save or rollback.
async function waitForScanSetup<T>(signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const onAbort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([start(), cancelled.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function handleScanV3(request: Request): Promise<Response> {
  let releaseSlot: (() => void) | null = null;
  let stage: ScanStage = "parse";
  try {
    assertScanAccess(request);
    assertJsonContentType(request.headers);
    // Stream-bounded body read prevents Transfer-Encoding: chunked memory exhaustion
    const rawBody = await readRequestBodyWithinLimit(request, MAX_BODY_BYTES, { signal: request.signal });
    if (rawBody === null) {
      throw new PublicScanError("Request body is too large.", 413, "request-rejected");
    }

    const plan = parseHostedScanPlan(rawBody, Boolean(process.env.SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN?.trim()));
    if (!plan.ok) throw new PublicScanError(plan.message, plan.status, plan.cause);
    const { request: scanRequest, region, visibility } = plan;

    stage = "rate-limit";
    const clientKey = clientKeyFromRequest(request);
    const rateCost = scanTokenCost(scanRequest);
    assertRateLimit(clientKey, Date.now(), rateCost);
    releaseSlot = await acquireScanSlot(undefined, request.signal);

    stage = "context";
    const ctx = await waitForScanSetup(request.signal, getV3RuntimeContext);
    const policy = visibility === "corpus" ? null : ctx.sharePolicy;
    if (visibility !== "corpus") {
      if (!policy) throw new PublicScanError("Saving reports is unavailable. Contact the scanner operator.", 503);
      const { maxCount } = policy;
      if (maxCount !== null && !(await waitForScanSetup(request.signal, () => ctx.reportIndex.hasShareCapacity(maxCount)))) {
        throw new V3ShareCapacityError();
      }
    }
    request.signal.throwIfAborted();
    stage = "scan";
    const { report: dispatchedReport, backend } = await dispatchScanV3(scanRequest, {
      region,
      upstreams: ctx.regionalUpstreams,
      signal: request.signal,
      defaultExecutor: (req) => scanSiteV3(req, { signal: request.signal })
    });
    request.signal.throwIfAborted();

    if (plan.raw.requestId && dispatchedReport.provenance.scannerVersion !== plan.raw.expectedScannerVersion) {
      throw new PublicScanError("The visit ran with a different scanner version. No link was created. Refresh before trying again.", 503);
    }

    stage = "project";
    // Always mint a coordinator-owned reportId for regional-worker results so a
    // remote worker can never overwrite an existing report in R2 or D1.
    const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const identifiedReport =
      backend === "regional-http-worker"
        ? { ...dispatchedReport, reportId: `${ymd}-${randomBytes(16).toString("hex")}` }
        : dispatchedReport;
    // Public projection rebuilds highlights. Redact the response itself as well
    // as the storage copy so the initial POST uses the same privacy rules.
    const report = redactScanReportV3(toPublicScanReportV3(identifiedReport));

    stage = "persist";
    const issued = Date.now();
    const deadline = policy
      ? latestShareExpiryMsV3(parseReportExpiryMsV3(report.scannedAt), issued, policy.maxAgeDays)
      : null;
    if (deadline !== null && !(deadline > issued)) throw new Error("Invalid share deadline");
    const expiresAt = deadline === null ? null : new Date(deadline).toISOString();
    await persistFreshReportV3(ctx, report, { visibility, expiresAt, maxCount: policy?.maxCount });
    void maybePruneExpiredV3Reports(ctx);

    return NextResponse.json(
      {
        ok: true,
        backend,
        requestId: plan.raw.requestId,
        receiptVersion: plan.raw.receiptVersion,
        reportId: report.reportId,
        reportDigest: liveReportDigestV3(report),
        visibility,
        issuedAt: new Date(issued).toISOString(),
        expiresAt,
        ...liveReportPathsV3(report.reportId),
        report
      },
      { headers: { "x-content-type-options": "nosniff", "cache-control": "private, no-store" } }
    );
  } catch (error) {
    if (stage !== "persist" && request.signal.aborted) {
      error = new PublicScanError(stage === "scan" || stage === "project"
        ? "The request ended. " + VISIT_RETRY_WARNING
        : "The request ended before the scan finished.", 499);
    }
    if (error instanceof V3ShareCapacityError) {
      const message = stage === "persist"
        ? `The visit ran. ${error.message} Starting again makes a new visit.`
        : error.message;
      error = new PublicScanError(message, 503);
    } else if (stage === "persist" && !(error instanceof PublicFacingError)) {
      // A store can commit and then lose the acknowledgement. Neither the
      // provider error nor an unconfirmed report link belongs in the reply.
      console.error("[v3/scan] could not confirm save", { stage });
      error = new PublicScanError(
        "The visit ran. The scanner could not confirm whether the report was saved. Starting again makes a new visit.",
        500
      );
    } else if (stage === "project" && !(error instanceof PublicFacingError)) {
      console.error("[v3/scan] could not prepare report", { stage });
      error = new PublicScanError(REPORT_PREPARATION_FAILED, 500);
    }
    const publicError = toPublicError(error, stage);
    const headers: Record<string, string> = { ...publicErrorHeaders(publicError) };
    if (!headers["Retry-After"]) {
      if (publicError.status === 429) headers["Retry-After"] = "60";
      // A 503 can also mean a bad configuration, a full store or a
      // failure after the visit ran. Only a refused slot suggests a wait.
      else if (publicError.status === 503 && publicError.cause === "scanner-busy") headers["Retry-After"] = "10";
    }
    return NextResponse.json(publicErrorBody(publicError), {
      status: publicError.status,
      headers
    });
  } finally {
    if (releaseSlot) releaseSlot();
  }
}
