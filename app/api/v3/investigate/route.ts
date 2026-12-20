import { assertScanAccess, scanAccessTokenConfigured } from "@/lib/access-control";
import { recordedBuildCommit } from "@/lib/build-provenance";
import { assertJsonContentType, readRequestBodyWithinLimit } from "@/lib/edge-scan-gate";
import {
  publicErrorBody, publicErrorHeaders, PublicFacingError, PublicScanError, toPublicError
} from "@/lib/public-errors";
import {
  acquireInvestigationSlot, assertRateLimit, clientKeyFromRequest, MAX_BODY_BYTES
} from "@/lib/scan-limits";
import {
  ADMISSION_HEADER, ADMISSION_VERSION, INVESTIGATION_COST, ONLINE_VERSION, parseInvestigation
} from "@/lib/v3/online/protocol";
import { investigate } from "@/lib/v3/online/run";
import { investigationStream } from "@/lib/v3/online/stream";
import { corsPreflight, withScanCors } from "../../cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function POST(request: Request) {
  let release: (() => void) | undefined;
  try {
    assertScanAccess(request);
    // No anonymous standalone Node service. In the managed deployment the
    // sole ingress strips client-supplied markers before routing any path.
    const managed = process.env.SITE_BEHAVIOR_LAB_SCANNER_EGRESS === "cloudflare-containers";
    if (managed ? request.headers.get(ADMISSION_HEADER) !== ADMISSION_VERSION : !scanAccessTokenConfigured()) {
      throw new PublicScanError("This scanner has not enabled online investigations.", 403, "request-rejected");
    }
    assertJsonContentType(request.headers);
    if (new URL(request.url).search) throw new PublicScanError("Do not include query parameters.", 400, "request-rejected");
    const raw = await readRequestBodyWithinLimit(request, MAX_BODY_BYTES, { signal: request.signal });
    if (raw === null) throw new PublicScanError("Request body is too large.", 413, "request-rejected");
    const plan = parseInvestigation(raw);
    if (!plan.ok) throw new PublicScanError(plan.message, plan.status, plan.cause);
    const deployment = managed && plan.intent.version === ONLINE_VERSION ? recordedBuildCommit() : undefined;
    if (deployment === null) throw new PublicScanError("Scanner build information unavailable.", 503);
    assertRateLimit(clientKeyFromRequest(request), Date.now(), INVESTIGATION_COST);
    release = await acquireInvestigationSlot(request.signal);
    request.signal.throwIfAborted();
    return withScanCors(request, investigationStream(plan.intent, request.signal, investigate, release, deployment));
  } catch (error) {
    release?.();
    // Generic errors can include a URL, browser log or a challenge.
    const issue = toPublicError(error instanceof PublicFacingError ? error :
      new PublicScanError("The investigation could not start.", 503));
    return withScanCors(request, Response.json(publicErrorBody(issue), {
      status: issue.status, headers: publicErrorHeaders(issue)
    }));
  }
}
