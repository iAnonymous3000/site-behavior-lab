import { RESPONSE_BYTE_CAPTURE_LOSS_DETAIL } from "./capture-loss-detail-contract";
import { captureLossDetailNote, recordedLossCount } from "./capture-loss-presentation";
import {
  fingerprintObserverLossLines,
  runHitGpcWorkerCaptureLoss,
  runHitInvalidUpstreamResponseCaptureLoss,
  runHitUnsettledRoutedRequests
} from "./comparison-eligibility";
import type { CaptureLossEntry } from "./scan-report-v2";
import { SHARED_WORKER_ENDED_AT_ONCE_WARNING_FRAGMENT } from "./shared-worker-ended-at-once";
import {
  runHitRequestRecordingCap,
  runUnsupportedEvidenceNotes,
  type ReportView,
  type RunView
} from "./scan-report-views";

/** Human phrasing for the recorded quality-reason vocabulary (RFC 5.3). */
const QUALITY_REASON_NOTES: Record<string, string> = {
  "budget-exhausted:request-cap": "the visit hit the scanner's request-recording cap, so its counts are truncated",
  "budget-exhausted:response-byte-cap":
    "the visit hit the scanner's total response-byte budget, so it stopped loading further content",
  "budget-exhausted:upload-byte-cap":
    "the visit hit the scanner's total request-byte budget, so it stopped forwarding further uploads",
  "budget-exhausted:proxy-traffic":
    "the visit hit the scan proxy's traffic budget, so it stopped forwarding further traffic",
  "capture-loss:fingerprint-observer":
    "the in-page fingerprint observer could not read every frame, so the fingerprinting evidence is incomplete",
  "capture-loss:pixel-decode":
    "one or more recognized advertising-pixel request bodies could not be read in full, so pixel event and advanced-matching detection are incomplete",
  "capture-loss:keystroke-probe":
    "the synthetic form-input probe did not finish, so late request evidence, counts, and input-capture detection may be incomplete",
  "capture-loss:gpc-worker":
    "the Worker instrumentation blocked or could not verify some Web Workers, so request evidence may be incomplete",
  "capture-loss:invalid-upstream-response":
    "the scan proxy rejected one or more invalid upstream responses, so the request evidence is incomplete",
  "capture-loss:unsettled-routed-requests":
    "the scan deadline arrived while one or more requests were still being handled, so the request evidence is incomplete",
  // v1 only (LEGACY_KEYSTROKE_PROBE_NAVIGATION_STOPPED_REASON). r2 reports the
  // same stop as a dropped requests-family capture loss.
  "capture-loss:keystroke-probe-navigation-stopped":
    "the synthetic form-input probe stopped one or more navigations started while it ran, so the request evidence is incomplete",
  // v1 only (LEGACY_KEYSTROKE_PROBE_REQUESTS_OMITTED_REASON and
  // LEGACY_CONSENT_INTERACTION_LEFT_SUBJECT_REASON). r2 reports both as
  // dropped capture losses on the families named.
  "capture-loss:keystroke-probe-requests-omitted":
    "requests from the synthetic form-input probe were omitted from the recorded request log and counts, so the request evidence is incomplete",
  "capture-loss:consent-interaction-left-subject":
    "the consent interaction left the recorded site, so the request, cookie, storage and fingerprinting evidence stops before the choice and is incomplete",
  // v1 only (LEGACY_PAGE_LEFT_SUBJECT_BEFORE_STATE_REASON,
  // LEGACY_KEYSTROKE_PROBE_PAGE_LEFT_REASON and
  // LEGACY_AUXILIARY_PAGE_REQUESTS_BLOCKED_REASON). r2 reports each as dropped
  // capture losses on the families named.
  "capture-loss:page-left-subject-before-state":
    "the page left the recorded site before the scanner finished reading its state, so the request, cookie, storage and fingerprinting evidence is incomplete",
  "capture-loss:keystroke-probe-page-left":
    "the page left the recorded site during the synthetic form-input probe, so the request and fingerprinting evidence is incomplete",
  "capture-loss:auxiliary-page-requests-blocked":
    "the page opened one or more new windows or tabs whose requests were blocked and left out of the request log, so the request evidence is incomplete",
  // Both generations (ROUTE_GUARD_REQUESTS_BLOCKED_REASON): derived by the
  // reader from the scanner's own "Blocked a request ..." line, since no
  // producer records a loss for a request its guard refused.
  "capture-loss:route-guard-requests-blocked":
    "the scanner's own network guard refused one or more requests, which were never sent and have no row, so the request evidence is incomplete",
  "capture-loss:page-subject-validity":
    "the bounded page-content collector was unavailable or unreadable, so the scanner could not verify the rendered document",
  // v1 only (LEGACY_STORAGE_SNAPSHOT_REASON). r2 reports the same read as a
  // storage-snapshot capture loss on the storage family.
  "capture-loss:storage-snapshot":
    "the scanner could not read the page's storage in full at the end of the visit, so the storage evidence is incomplete",
  // v1 only (LEGACY_CONSENT_BANNER_INCOMPLETE_REASON and
  // LEGACY_CONSENT_RELOAD_LEFT_SUBJECT_REASON). r2 reports the first as a
  // consent-banner detector that is not complete, the second as a dropped
  // consent-verification capture loss.
  "capture-loss:consent-banner":
    "the scanner's cookie/consent banner search or choice did not complete, so consent-banner findings are incomplete",
  "capture-loss:consent-reload-left-subject":
    "the post-consent reload left the recorded site, so the consent verification is incomplete",
  // v1 only (LEGACY_POLICY_LINK_CANDIDATES_REASON). r2 reports the same search
  // as a policy-link-candidates capture loss.
  "capture-loss:policy-link-candidates":
    "the scanner's search for a privacy-policy link did not cover every link on the page, so privacy-policy findings are incomplete",
  // v1 only (LEGACY_CNAME_CANDIDATES_OMITTED_REASON). r2 reports the same
  // bound as a cname-lookups capture loss.
  "capture-loss:cname-candidates-omitted":
    "the scanner looked up CNAME records for only some of the first-party subdomains the page contacted, so CNAME cloaking findings are incomplete",
  // v1 only (LEGACY_CNAME_LOOKUP_FAILED_REASON). r2 reports the same failure
  // as a cname-lookups capture loss.
  "capture-loss:cname-lookup-failed":
    "the scanner could not complete one or more CNAME lookups for the first-party subdomains the page contacted, so CNAME cloaking findings are incomplete",
  // v1 only (LEGACY_LISTENER_DETECTION_WITHHELD_REASON). r2 reports the same
  // drop as a capture-loss detail, never as this reason.
  "capture-loss:public-fingerprint-detections":
    "a session-recording or input-monitoring detection named a script origin with no publishable registrable domain and was withheld, so session-recording and input-monitoring findings are incomplete",
  // v1 only (LEGACY_KEYSTROKE_PROBE_REQUEST_UNREAD_REASON). r2 reports the
  // same probe as a partial detector with a keystroke-probe capture loss.
  "capture-loss:keystroke-probe-request-unread":
    "the synthetic form-input probe stopped, or could not read in full, a request that may have carried its test value, so input-capture detection is incomplete",
  // v1 only (LEGACY_KEYSTROKE_PROBE_TEST_INCOMPLETE_REASON and
  // LEGACY_KEYSTROKE_PROBE_SUBJECT_LOST_REASON). r2 reports both as a keystroke
  // detector that is not complete.
  "capture-loss:keystroke-probe-test-incomplete":
    "the synthetic form-input probe did not complete its test, so input-capture detection is incomplete",
  "capture-loss:keystroke-probe-subject-lost":
    "the page was off the recorded site before or during the synthetic form-input probe, so input-capture detection is incomplete"
};

const FINGERPRINT_LISTENER_ATTRIBUTION_NOTE =
  "the in-page fingerprint observer could not attribute every event listener to the script that registered it, so the fingerprinting evidence is incomplete";

const FINGERPRINT_WORKER_REALM_NOTE =
  "the fingerprint observer could not read one or more Web Workers the page started, so the fingerprinting evidence is incomplete";

const FINGERPRINT_CANVAS_EVIDENCE_NOTE =
  "one or more frames used more canvases or drew more canvas text than the in-page fingerprint observer keeps, so the fingerprinting evidence is incomplete";

const FINGERPRINT_CANVAS_FONT_EVIDENCE_NOTE =
  "one or more frames measured more canvas text or fonts than the in-page fingerprint observer keeps, so the fingerprinting evidence is incomplete";

// The v1 line's own words, whatever its count (fingerprint-observer@10).
const FINGERPRINT_SHARED_WORKERS_ENDED_AT_ONCE_NOTE = `the page started one or more shared workers that ${SHARED_WORKER_ENDED_AT_ONCE_WARNING_FRAGMENT} them, so the fingerprinting evidence is incomplete`;

const RESPONSE_BYTE_LIMIT_WARNING = /reaching the ([1-9][0-9,]* MiB) aggregate response-byte budget/;
const UPLOAD_BYTE_LIMIT_WARNING = /reaching the ([1-9][0-9,]* MiB) aggregate upload-byte budget/;
const REQUEST_RECORDING_LIMIT_WARNING = /stopped recording or loading additional requests after ([1-9][0-9,]*) requests/;

function warningLimit(warnings: readonly string[], pattern: RegExp): string | null {
  for (const warning of warnings) {
    const match = pattern.exec(warning);
    if (match) return match[1];
  }
  return null;
}

function responseByteLimitFromWarnings(warnings: readonly string[]): string | null {
  return warningLimit(warnings, RESPONSE_BYTE_LIMIT_WARNING);
}

function uploadByteLimitFromWarnings(warnings: readonly string[]): string | null {
  return warningLimit(warnings, UPLOAD_BYTE_LIMIT_WARNING);
}

function requestRecordingLimitFromWarnings(warnings: readonly string[]): number | null {
  const recorded = warningLimit(warnings, REQUEST_RECORDING_LIMIT_WARNING);
  if (recorded === null) return null;
  const parsed = Number(recorded.replaceAll(",", ""));
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Own-property lookup only, matching `pixelCatalogFor` in
 * lib/redact-scan-report-v1.ts. A plain object literal resolves inherited
 * Object.prototype members, so a key of "constructor", "toString", or
 * "valueOf" returns a truthy Function that walks straight past a `if (mapped)`
 * guard or defeats a `?? fallback`, and then renders its source text into
 * reader-facing prose.
 *
 * Report validation closes both vocabularies this is used for today
 * (`isQualityReasons` pins the base reasons and their two prefixes;
 * `only(byFamily, EVIDENCE_FAMILIES)` pins the family keys), so this is not a
 * live hole. It is here because the pixel catalog had the identical shape,
 * proved reachable from imported and uploaded reports, and was fixed without
 * the pattern reaching the two remaining literal-keyed lookups on report data.
 */
function ownNote(table: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * Open producer vocabularies never reach the page as raw slugs. Precise first-
 * party capture-loss details are rendered below from their semantic registry.
 */
function qualityReasonNote(run: RunView, reason: string): string {
  // One legacy reason, six v1 warnings, and each note is true only of its
  // own line's state. The frame note wins when its line is present, since an
  // unreadable frame is the widest loss; otherwise the worker note, which
  // says nothing about frames; the listener note only when neither is there,
  // because it implies every frame was read; then the canvas note and the
  // font note, which imply the same; then the note for shared workers that
  // ended at once, which says nothing about any realm the observer read.
  if (reason === "capture-loss:fingerprint-observer") {
    const lines = fingerprintObserverLossLines(run);
    if (!lines.frame && lines.workerRealm) return FINGERPRINT_WORKER_REALM_NOTE;
    if (!lines.frame && lines.listener) return FINGERPRINT_LISTENER_ATTRIBUTION_NOTE;
    if (!lines.frame && lines.canvasEvidence) return FINGERPRINT_CANVAS_EVIDENCE_NOTE;
    if (!lines.frame && lines.canvasFontEvidence) return FINGERPRINT_CANVAS_FONT_EVIDENCE_NOTE;
    if (!lines.frame && lines.sharedWorkersEndedAtOnce) return FINGERPRINT_SHARED_WORKERS_ENDED_AT_ONCE_NOTE;
  }
  const mapped = ownNote(QUALITY_REASON_NOTES, reason);
  if (mapped) return mapped;
  const budget = reason.startsWith("budget-exhausted:") ? reason.slice("budget-exhausted:".length) : null;
  if (budget === RESPONSE_BYTE_CAPTURE_LOSS_DETAIL) {
    const limit = responseByteLimitFromWarnings(run.warnings);
    return `the visit exhausted its ${limit ? `${limit} ` : ""}aggregate response-byte budget`;
  }
  if (budget === "request-upload") {
    const limit = uploadByteLimitFromWarnings(run.warnings);
    return `the visit exhausted its ${limit ? `${limit} ` : ""}aggregate upload-byte budget`;
  }
  if (budget === "request-capture" && run.quality.origin === "recorded") {
    const requestCountCap = runHitRequestRecordingCap(run);
    const responseByteCap = responseByteLimitFromWarnings(run.warnings) !== null;
    const distinctResponseByteBudget =
      run.quality.facts?.budgetsExhausted.includes(RESPONSE_BYTE_CAPTURE_LOSS_DETAIL) ?? false;
    if (requestCountCap && responseByteCap && !distinctResponseByteBudget) {
      return "the visit exhausted both its request-count and aggregate response-byte budgets";
    }
    if (responseByteCap && !distinctResponseByteBudget && !requestCountCap) {
      return `the visit exhausted its ${responseByteLimitFromWarnings(run.warnings)} aggregate response-byte budget`;
    }
    if (requestCountCap) {
      const requestLimit = requestRecordingLimitFromWarnings(run.warnings);
      return requestLimit === null
        ? "the visit exhausted its configured request routing and recording budget"
        : `the visit exhausted its ${requestLimit.toLocaleString("en-US")}-request routing and recording budget`;
    }
  }
  if (budget) return "the visit exhausted a producer-defined collection budget";
  if (reason.startsWith("capture-loss:")) {
    return "the run recorded a collection loss that prevents a complete visit";
  }
  return run.quality.origin === "legacy-derived"
    ? "the visit shows a quality limitation derived from its status and warnings"
    : "the run recorded a quality limitation";
}

function presentationLoss(run: RunView, loss: CaptureLossEntry): CaptureLossEntry {
  // Historical Node reports used `request-capture` for both independent
  // ceilings. The warning remains the only recorded discriminator on those
  // immutable wires. Resolve only when exactly one cause is proven.
  if (
    loss.detail === "request-capture" &&
    responseByteLimitFromWarnings(run.warnings) !== null &&
    !runHitRequestRecordingCap(run)
  ) {
    return { ...loss, detail: RESPONSE_BYTE_CAPTURE_LOSS_DETAIL };
  }
  return loss;
}

function censoredFamilyDetailNote(run: RunView, family: string): string {
  const responseByteLimit = responseByteLimitFromWarnings(run.warnings);
  const uploadByteLimit = uploadByteLimitFromWarnings(run.warnings);
  const historicalMergedRequestAndByteLoss =
    responseByteLimit !== null &&
    runHitRequestRecordingCap(run) &&
    !(run.quality.facts?.captureLoss ?? []).some(
      (loss) => loss.family === family && loss.detail === RESPONSE_BYTE_CAPTURE_LOSS_DETAIL
    );
  // The r2 twin of the v1 rule in qualityReasonNote: one capture-loss detail,
  // five warnings, only the warnings say which state the run was in, and the
  // precedence is the same: frame, worker, listener, canvas, font.
  const fingerprintLines = fingerprintObserverLossLines(run);
  const fingerprintWorkerRealmLoss = !fingerprintLines.frame && fingerprintLines.workerRealm;
  const fingerprintListenerAttributionOnly =
    fingerprintLines.listener && !fingerprintLines.frame && !fingerprintLines.workerRealm;
  const fingerprintCanvasEvidenceOnly =
    fingerprintLines.canvasEvidence && !fingerprintLines.frame && !fingerprintLines.workerRealm && !fingerprintLines.listener;
  const fingerprintCanvasFontEvidenceOnly =
    fingerprintLines.canvasFontEvidence &&
    !fingerprintLines.frame &&
    !fingerprintLines.workerRealm &&
    !fingerprintLines.listener &&
    !fingerprintLines.canvasEvidence;
  // The historical producer only distinguished these dropped requests in
  // warnings. Never partition a merged count, or infer the cause of a phase loss.
  const undetailed = (run.quality.facts?.captureLoss ?? []).filter(loss => loss.family === "requests" && !loss.detail);
  const gpcOnly = family === "requests" && undetailed.length === 1 && undetailed[0].phaseId === null &&
    undetailed[0].kind === "dropped" && runHitGpcWorkerCaptureLoss(run) &&
    !runHitInvalidUpstreamResponseCaptureLoss(run) && !runHitUnsettledRoutedRequests(run);
  const details = Array.from(
    new Set(
      (run.quality.facts?.captureLoss ?? [])
        .filter((loss) => loss.family === family)
        .map((loss) => {
          if (gpcOnly && loss === undetailed[0]) {
            return `${QUALITY_REASON_NOTES["capture-loss:gpc-worker"]} (${recordedLossCount(loss.count)} for Worker instrumentation)`;
          }
          return captureLossDetailNote(presentationLoss(run, loss), {
            ...(responseByteLimit === null ? {} : { responseByteLimit }),
            ...(uploadByteLimit === null ? {} : { uploadByteLimit }),
            ...(historicalMergedRequestAndByteLoss ? { historicalMergedRequestAndByteLoss: true } : {}),
            ...(fingerprintWorkerRealmLoss ? { fingerprintWorkerRealmLoss: true } : {}),
            ...(fingerprintListenerAttributionOnly ? { fingerprintListenerAttributionOnly: true } : {}),
            ...(fingerprintCanvasEvidenceOnly ? { fingerprintCanvasEvidenceOnly: true } : {}),
            ...(fingerprintCanvasFontEvidenceOnly ? { fingerprintCanvasFontEvidenceOnly: true } : {})
          });
        })
    )
  );
  return details.length === 0 ? "" : `: ${details.join("; ")}`;
}

const EVIDENCE_FAMILY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  requests: "request",
  cookies: "cookie",
  storage: "storage",
  fingerprinting: "fingerprinting",
  "detector-output": "detector output",
  "consent-verification": "consent verification"
});

/** Human-readable notes on evidence the run did not finish collecting. */
export function runCensorshipNotes(run: RunView): string[] {
  const notes: string[] = [];
  for (const reason of run.quality.reasons) {
    if (reason !== "http-error-status") notes.push(qualityReasonNote(run, reason));
    if (reason === "capture-loss:fingerprint-observer" && run.quality.origin !== "recorded") {
      // A short-lived shared worker can end with the frame that started it.
      // The legacy reason covers both losses, but neither explains the other.
      const lines = fingerprintObserverLossLines(run);
      if (lines.sharedWorkersEndedAtOnce && !notes.includes(FINGERPRINT_SHARED_WORKERS_ENDED_AT_ONCE_NOTE)) {
        notes.push(FINGERPRINT_SHARED_WORKERS_ENDED_AT_ONCE_NOTE);
      }
    }
  }
  if (run.quality.byFamily) {
    for (const [family, entry] of Object.entries(run.quality.byFamily)) {
      if (entry.outcome !== "censored") continue;
      const familyLosses = run.quality.facts?.captureLoss.filter((loss) => loss.family === family) ?? [];
      if (familyLosses.length > 0 && familyLosses.every((loss) => loss.detail === "pagegraph-unsupported")) {
        continue;
      }
      notes.push(
        `${ownNote(EVIDENCE_FAMILY_LABELS, family) ?? "recorded"} evidence was censored before completion${
          censoredFamilyDetailNote(run, family) || ": the producer recorded incomplete collection"
        }`
      );
    }
  }
  return notes;
}

/** A prominent reader-facing notice when this report's evidence is incomplete. */
export function degradedRunNotice(view: ReportView): string | null {
  const failed = view.runs.filter((run) => run.quality.outcome === "failed");
  const cutShort = view.runs.filter(
    (run) => run.quality.outcome !== "failed" && runCensorshipNotes(run).length > 0
  );
  if (failed.length === 0 && cutShort.length === 0) return null;

  const parts: string[] = [];
  if (failed.length > 0) {
    parts.push(failed.length === 2 && view.runs.length === 2
      ? "Neither visit completed"
      : `${view.runs.length === 1 ? "The visit" : `${failed.length} of ${view.runs.length} visits`} did not complete`);
  }
  if (cutShort.length > 0) {
    const reasons = [...new Set(cutShort.flatMap((run) => runCensorshipNotes(run)))];
    parts.push(
      `evidence was cut short before completion (${reasons.slice(0, 2).join("; ")}${reasons.length > 2 ? `; and ${reasons.length - 2} more` : ""})`
    );
  }
  const lowerBoundClause =
    failed.length > 0
      ? `Counts below are lower bounds for ${failed.length === 1 ? "a visit" : "visits"} that did not finish, so an absence here is especially weak evidence.`
      : "Counts for the affected evidence are lower bounds; families that completed carry only their ordinary limits.";
  return `Incomplete evidence: ${parts.join(", and ")}. ${lowerBoundClause} The evidence receipt states the exact per-visit quality.`;
}

/** One-line run-quality summary for the methodology and evidence receipt. */
export function runQualitySummary(run: RunView): string {
  const basis =
    run.conditions.automation === "brave-pagegraph"
      ? "declared by the supplied PageGraph sidecar"
      : run.quality.origin === "recorded"
        ? "recorded by the scanner"
        : "derived from status and warnings";
  if (run.quality.outcome === "failed") {
    const status = typeof run.status === "number" && run.status >= 400 ? ` (HTTP ${run.status})` : "";
    return `failed${status}; ${basis}`;
  }
  const notes = runCensorshipNotes(run);
  const unsupported = runUnsupportedEvidenceNotes(run);
  if (notes.length > 0) {
    return `cut short: ${notes.join("; ")}${unsupported.length > 0 ? `; unsupported: ${unsupported.join("; ")}` : ""}; ${basis}`;
  }
  if (unsupported.length > 0) {
    return `complete for supported evidence; unsupported: ${unsupported.join("; ")}; ${basis}`;
  }
  return `complete; ${basis}`;
}
