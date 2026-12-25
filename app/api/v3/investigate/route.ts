import { assertScanAccess, scanAccessTokenConfigured } from "@/lib/access-control";
import { recordedBuildCommit } from "@/lib/build-provenance";
import { assertJsonContentType, readRequestBodyWithinLimit } from "@/lib/edge-scan-gate";
import {
  publicErrorBody, publicErrorHeaders, PublicFacingError, PublicScanError, toPublicError
} from "@/lib/public-errors";
import {
  acquireInvestigationSlot, assertRateLimit, clientKeyFromRequest, MAX_BODY_BYTES, peekRateLimit
} from "@/lib/scan-limits";
import {
  ADMISSION_BUILD_HEADER, ADMISSION_HEADER, ADMISSION_VERSION, INVESTIGATION_COST, LEGACY_VERSION, parseInvestigation, SLOT_REFUSAL_HEADER
} from "@/lib/v3/online/protocol";
import { logInvestigationFailure } from "@/lib/v3/online/failure";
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
    const deployment = managed && plan.intent.version !== LEGACY_VERSION ? recordedBuildCommit() : undefined;
    // A signed receipt binds both ends of this hop to the same build.
    // Refuse before taking a slot, charging local quota or starting visits.
    if (deployment === null || (deployment !== undefined && request.headers.get(ADMISSION_BUILD_HEADER) !== deployment)) {
      const issue = toPublicError(new PublicScanError(
        "The scanner cannot confirm a matching build. No visits ran. Try again later.", 503, undefined, 30
      ));
      const headers = publicErrorHeaders(issue);
      headers[SLOT_REFUSAL_HEADER] = "build-mismatch";
      return withScanCors(request, Response.json(publicErrorBody(issue), { status: issue.status, headers }));
    }
    const client = clientKeyFromRequest(request);
    peekRateLimit(client, Date.now(), INVESTIGATION_COST);
    try {
      release = await acquireInvestigationSlot(request.signal);
    } catch (error) {
      // Only a definite slot refusal here proves no browser work began. Other failures,
      // including a lost response, must not authorize a quota reversal.
      if (!(error instanceof PublicScanError) || error.failureCause !== "scanner-busy") throw error;
      const issue = toPublicError(new PublicScanError(error.message, 503, "scanner-busy", 30));
      const headers = publicErrorHeaders(issue);
      if (managed) headers[SLOT_REFUSAL_HEADER] = "scanner-busy";
      return withScanCors(request, Response.json(publicErrorBody(issue), { status: issue.status, headers }));
    }
    request.signal.throwIfAborted();
    assertRateLimit(client, Date.now(), INVESTIGATION_COST);
    return withScanCors(request, investigationStream(plan.intent, request.signal, investigate, release, deployment));
  } catch (error) {
    release?.();
    logInvestigationFailure("admission", error, request.signal);
    // Generic errors can include a URL, browser log or a challenge.
    const issue = toPublicError(error instanceof PublicFacingError ? error :
      new PublicScanError("The investigation could not start.", 503));
    return withScanCors(request, Response.json(publicErrorBody(issue), {
      status: issue.status, headers: publicErrorHeaders(issue)
    }));
  }
}
