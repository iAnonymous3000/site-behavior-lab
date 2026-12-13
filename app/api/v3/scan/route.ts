import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { assertScanAccess } from "@/lib/access-control";
import { assertJsonContentType, readRequestBodyWithinLimit, scanTokenCost } from "@/lib/edge-scan-gate";
import { PublicFacingError, PublicScanError, publicErrorBody, publicErrorHeaders, toPublicError } from "@/lib/public-errors";
import {
  acquireScanSlot,
  assertRateLimit,
  clientKeyFromRequest,
  MAX_BODY_BYTES
} from "@/lib/scan-limits";
import { distinctV3ComparisonAxes, tooManyV3ComparisonsMessage, v3MaxComparisons } from "@/lib/v3/comparison-limits";
import { toPublicScanReportV3 } from "@/lib/v3/public-report";
import { redactScanReportV3 } from "@/lib/v3/redaction";
import {
  getV3RuntimeContext,
  maybePruneExpiredV3Reports,
  persistFreshReportV3
} from "@/lib/v3/runtime/store-context";
import { V3ShareCapacityError } from "@/lib/v3/share-retention";
import { dispatchScanV3, type ScanRegionIdV3 } from "@/lib/v3/runtime/worker-dispatch";
import { scanSiteV3, type ScanRequestV3 } from "@/lib/v3/scanner";
import type { ConsentModeV3, ScanDeviceV3, ShieldsModeV3 } from "@/lib/v3/schema";
import type { IndexedReportVisibilityV3 } from "@/lib/v3/storage/report-index";
import { corsPreflight, withScanCors } from "../../cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_DEVICES = new Set<ScanDeviceV3>(["desktop", "mobile"]);
const VALID_SHIELDS = new Set<ShieldsModeV3>(["off", "standard", "aggressive"]);
const VALID_CONSENT = new Set<ConsentModeV3>(["observe", "accept-all", "reject-all"]);
const VALID_REGIONS = new Set<ScanRegionIdV3>(["auto", "us-east", "eu-central", "ap-northeast"]);
const VALID_VISIBILITY = new Set<IndexedReportVisibilityV3>(["public", "unlisted", "corpus"]);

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
  let stage: "parse" | "rate-limit" | "context" | "scan" | "persist" = "parse";
  try {
    assertScanAccess(request);
    assertJsonContentType(request.headers);
    // Stream-bounded body read prevents Transfer-Encoding: chunked memory exhaustion
    const rawBody = await readRequestBodyWithinLimit(request, MAX_BODY_BYTES, { signal: request.signal });
    if (rawBody === null) {
      throw new PublicScanError("Request body is too large.", 413, "request-rejected");
    }

    let raw: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        raw = parsed as Record<string, unknown>;
      }
    } catch {
      throw new PublicScanError("Request body must be valid JSON.", 400, "request-rejected");
    }
    if (!raw || typeof raw.url !== "string" || !raw.url.trim()) {
      throw new PublicScanError("A valid http(s) URL is required.", 400, "invalid-url");
    }

    const isOperatorAuthenticated = Boolean(process.env.SITE_BEHAVIOR_LAB_SCAN_ACCESS_TOKEN?.trim());

    const device: ScanDeviceV3 =
      typeof raw.device === "string" && VALID_DEVICES.has(raw.device as ScanDeviceV3)
        ? (raw.device as ScanDeviceV3)
        : "desktop";
    const shieldsMode: ShieldsModeV3 =
      typeof raw.shieldsMode === "string" && VALID_SHIELDS.has(raw.shieldsMode as ShieldsModeV3)
        ? (raw.shieldsMode as ShieldsModeV3)
        : "off";
    const consentMode: ConsentModeV3 =
      typeof raw.consentMode === "string" && VALID_CONSENT.has(raw.consentMode as ConsentModeV3)
        ? (raw.consentMode as ConsentModeV3)
        : "observe";
    const region: ScanRegionIdV3 =
      typeof raw.region === "string" && VALID_REGIONS.has(raw.region as ScanRegionIdV3)
        ? (raw.region as ScanRegionIdV3)
        : "auto";

    const visibility: IndexedReportVisibilityV3 =
      typeof raw.visibility === "string" && VALID_VISIBILITY.has(raw.visibility as IndexedReportVisibilityV3)
        ? (raw.visibility as IndexedReportVisibilityV3)
        : "unlisted";
    // Prevent unauthenticated callers from poisoning the public directory or
    // curated corpus tier; public/corpus indexing requires operator authorization.
    if ((visibility === "corpus" || visibility === "public") && !isOperatorAuthenticated) {
      throw new PublicScanError(
        "Public and curated corpus indexing require operator authorization; unauthenticated scans are unlisted.",
        403,
        "request-rejected"
      );
    }

    // The edge gate applies the same limit before any charge
    // (lib/v3/comparison-limits.ts); this is the Node-side refusal.
    const gpcEnabled = Boolean(raw.gpcEnabled);
    const comparisons = distinctV3ComparisonAxes(raw.comparisons, {
      gpcEnabled,
      shieldsMode,
      consentMode
    });
    const maxComparisons = v3MaxComparisons(isOperatorAuthenticated);
    if (comparisons.length > maxComparisons) {
      throw new PublicScanError(tooManyV3ComparisonsMessage(maxComparisons), 400, "request-rejected");
    }

    stage = "rate-limit";
    const clientKey = clientKeyFromRequest(request);
    const rateCost = scanTokenCost({ comparisons, gpcEnabled, shieldsMode, consentMode });
    assertRateLimit(clientKey, Date.now(), rateCost);
    releaseSlot = await acquireScanSlot(undefined, request.signal);

    const scanRequest: ScanRequestV3 = {
      url: raw.url.trim(),
      device,
      gpcEnabled,
      shieldsMode,
      consentMode,
      scrollCheck: raw.scrollCheck !== false,
      activeInputProbe: raw.activeInputProbe !== false,
      policyCheck: raw.policyCheck !== false,
      comparisons,
      acquisition: "live-api"
    };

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
    const expiresAt = policy ? new Date(Date.now() + policy.maxAgeDays * 86_400_000).toISOString() : null;
    await persistFreshReportV3(ctx, report, { visibility, expiresAt, maxCount: policy?.maxCount });
    void maybePruneExpiredV3Reports(ctx);

    return NextResponse.json(
      {
        ok: true,
        backend,
        reportId: report.reportId,
        expiresAt,
        sharePath: `/v3/reports/${report.reportId}`,
        apiPath: `/api/v3/reports/${report.reportId}`,
        pdfPath: `/api/v3/reports/${report.reportId}/pdf`,
        report
      },
      { headers: { "x-content-type-options": "nosniff" } }
    );
  } catch (error) {
    if (stage !== "persist" && request.signal.aborted) {
      error = new PublicScanError("The request ended before the scan finished.", 499);
    }
    if (error instanceof V3ShareCapacityError) error = new PublicScanError(error.message, 503);
    if (!(error instanceof PublicFacingError)) {
      const errObj = error instanceof Error ? error : null;
      const errCode =
        error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string"
          ? (error as { code: string }).code
          : undefined;
      console.error("[v3/scan] unexpected failure", {
        stage,
        name: errObj?.name ?? typeof error,
        ...(errCode ? { code: errCode } : {})
      });
    }
    const publicError = toPublicError(error);
    const headers: Record<string, string> = { ...publicErrorHeaders(publicError) };
    if (!headers["Retry-After"]) {
      if (publicError.status === 429) headers["Retry-After"] = "60";
      else if (publicError.status === 503) headers["Retry-After"] = "10";
    }
    return NextResponse.json(publicErrorBody(publicError), {
      status: publicError.status,
      headers
    });
  } finally {
    if (releaseSlot) releaseSlot();
  }
}
