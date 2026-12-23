import {
  CAPTURE_LOSS_DETAIL_CONTRACT,
  RESPONSE_BYTE_CAPTURE_LOSS_DETAIL,
  isKnownCaptureLossDetail,
  type KnownCaptureLossDetail
} from "./capture-loss-detail-contract";
import type { CaptureLossEntry } from "./scan-report-v2";
import { FINGERPRINT_SHARED_WORKER_ENDED_DETAIL, sharedWorkersEndedAtOnceClause } from "./shared-worker-ended-at-once";

type CaptureLossPresentation = readonly [
  /** Human subject for losses whose recorded count has no stable unit. */
  subject: string | null,
  /** Stable unit for a positive recorded count. */
  singular?: string,
  plural?: string
];

const PUBLIC_PROJECTION_PRESENTATION = ["the public report omitted evidence"] as const;

function assertNever(value: never): never {
  throw new Error(`unpresented first-party capture-loss detail: ${String(value)}`);
}

/**
 * Human presentation for every first-party detail token.
 *
 * This exhaustive switch is the compiler gate: adding a producer token to the
 * semantic contract without reader handling makes the default call fail
 * TypeScript's `never` check. Grouped public-projection markers deliberately
 * share one honest presentation because their counts have different units;
 * naming a made-up common unit would be worse than retaining the wire count.
 * Unknown conforming producers still receive generic safe copy.
 */
function captureLossPresentation(detail: KnownCaptureLossDetail): CaptureLossPresentation {
  switch (detail) {
    case "request-capture":
      return [null, "request routing or recording event"];
    case RESPONSE_BYTE_CAPTURE_LOSS_DETAIL:
      return [null, "response stream or proxy tunnel", "response streams or proxy tunnels"];
    case "request-upload":
      return [null, "upload stream or proxy tunnel", "upload streams or proxy tunnels"];
    case "proxy-traffic":
      return [null, "proxy transaction"];
    case "cookie-snapshot":
    case "storage-snapshot":
      return [null, "snapshot operation"];
    case "fingerprint-observer":
      return ["the in-page fingerprint observer"];
    case FINGERPRINT_SHARED_WORKER_ENDED_DETAIL:
      return [null, "shared worker that ended at once", "shared workers that ended at once"];
    case "keystroke-probe":
      return ["the synthetic keystroke probe"];
    case "cname-lookups":
      return [null, "CNAME lookup"];
    case "pixel-decode":
      return [null, "pixel request body"];
    case "consent-banner":
      return ["the consent-banner probe"];
    case "policy-visit":
      return [null, "privacy-policy visit"];
    case "policy-link-candidates":
      return ["the privacy-policy link search"];
    case "keystroke-probe-capture":
      return ["the synthetic keystroke probe"];
    case "page-title":
      return ["the page title capture"];
    case "page-subject-validity":
      return ["the page-subject validity check"];
    case "consent-verification":
      return [null, "consent verification"];
    case "public-request-unregistrable-hosts":
    case "public-request-records":
    case "public-cookie-mutations":
    case "public-cookie-final":
    case "public-storage-mutations":
    case "public-storage-final":
    case "public-fingerprint-events":
    case "public-fingerprint-detections":
    case "public-cname-cloaks":
    case "public-pixel-events":
    case "public-policy-claims":
    case "public-policy-entities":
    case "public-warnings":
    case "public-consent-observations":
      return PUBLIC_PROJECTION_PRESENTATION;
    case "pagegraph-unsupported":
      return ["an evidence family unsupported by the PageGraph producer"];
    case "pagegraph-request-loss":
      return ["PageGraph request collection"];
    case "pagegraph-frame-scope":
      return [null, "frame marker"];
    case "pagegraph-invalid-request":
      return [null, "request record"];
    case "r2-navigation-status-unrepresentable":
    case "r2-request-status-unrepresentable":
      return [null, "status observation"];
    default:
      return assertNever(detail);
  }
}

function countLabel(count: number, presentation: CaptureLossPresentation): string {
  const singular = presentation[1]!;
  return `${count.toLocaleString("en-US")} ${count === 1 ? singular : (presentation[2] ?? `${singular}s`)}`;
}

export function recordedLossCount(count: number): string {
  return `recorded loss count: ${count.toLocaleString("en-US")}`;
}

function describedAction(kind: CaptureLossEntry["kind"], count: number): string {
  const singular = count === 1;
  switch (kind) {
    case "cap":
      return singular ? "was cut off at the configured ceiling" : "were cut off at the configured ceiling";
    case "clipped":
      return singular ? "was omitted at the public evidence ceiling" : "were omitted at the public evidence ceiling";
    case "truncated":
      return "did not finish before collection stopped";
    case "timeout":
      return "did not finish before the deadline";
    case "dropped":
      return "did not produce usable evidence";
  }
}

export function captureLossDetailNote(
  loss: CaptureLossEntry,
  options: {
    responseByteLimit?: string;
    uploadByteLimit?: string;
    historicalMergedRequestAndByteLoss?: boolean;
    /**
     * The run's warnings carry the listener-attribution line and not the
     * unreadable-frame line. fingerprint-observer@4 records both states under
     * one detail, so the warning is the only discriminator on the wire.
     */
    fingerprintListenerAttributionOnly?: boolean;
    /**
     * The run's warnings carry the worker realm line and not the
     * unreadable-frame line. The same detail counts unread worker realms
     * beside frames, and only the warning says a worker was among them.
     */
    fingerprintWorkerRealmLoss?: boolean;
    /**
     * The run's warnings carry a canvas evidence line (fingerprint-observer@7)
     * and none of the frame, worker or listener lines: every frame was read
     * and the loss is a withheld canvas summary.
     */
    fingerprintCanvasEvidenceOnly?: boolean;
    /** The same for the font-measurement line, with no canvas line either. */
    fingerprintCanvasFontEvidenceOnly?: boolean;
  } = {}
): string {
  const detail = loss.detail;
  if (detail === undefined || !isKnownCaptureLossDetail(detail)) {
    return `the producer recorded an additional collection loss (${recordedLossCount(loss.count)})`;
  }

  const presentation = captureLossPresentation(detail);
  if (detail === "storage-snapshot" && loss.kind === "truncated" && loss.count > 0) {
    // A failed collection also used count 1. Only larger counts are unambiguous.
    return loss.count === 1
      ? "the storage snapshot was incomplete (recorded loss count: 1)"
      : `${loss.count.toLocaleString("en-US")} storage entries were left out at the scanner's storage read limits`;
  }
  if (detail === "public-request-unregistrable-hosts") {
    return `${loss.count.toLocaleString("en-US")} ${loss.count === 1 ? "request was" : "requests were"} omitted because the host had no registrable domain`;
  }
  if (presentation === PUBLIC_PROJECTION_PRESENTATION) {
    return `${presentation[0]} (${recordedLossCount(loss.count)})`;
  }
  if (detail === FINGERPRINT_SHARED_WORKER_ENDED_DETAIL && Number.isSafeInteger(loss.count) && loss.count > 0) {
    // Its own detail and its own words (fingerprint-observer@10): the v1
    // line's clause, which says what is known and that whether they ran is
    // not. No warning is needed to choose it.
    return sharedWorkersEndedAtOnceClause(loss.count);
  }
  if (detail === "fingerprint-observer" && options.fingerprintWorkerRealmLoss) {
    // Every frame of the final read was read, so "did not finish" would be
    // false of the page's own observer. Like the listener sentence below,
    // this claims only what the worker line proves: in a consent mode an
    // entry from the passive-boundary read can be a frame's or a worker's.
    return `the fingerprint observer could not read one or more Web Workers the page started (${recordedLossCount(
      loss.count
    )})`;
  }
  if (detail === "fingerprint-observer" && options.fingerprintListenerAttributionOnly) {
    // Every frame of the final read was read and its events were kept, so
    // "did not finish" would be false. This sentence claims only what the
    // listener line proves, and never that every frame was read: in a consent
    // mode an entry from the passive-boundary read can be either state.
    return `${presentation[0]} could not attribute every event listener to the script that registered it (${recordedLossCount(
      loss.count
    )})`;
  }
  if (detail === "fingerprint-observer" && options.fingerprintCanvasEvidenceOnly) {
    // Every frame was read and its other evidence kept; like the listener
    // sentence, this claims only what its line proves.
    return `${presentation[0]} kept only part of the canvas evidence: one or more frames used more canvases or drew more canvas text than it keeps (${recordedLossCount(
      loss.count
    )})`;
  }
  if (detail === "fingerprint-observer" && options.fingerprintCanvasFontEvidenceOnly) {
    return `${presentation[0]} kept only part of the font measurements: one or more frames measured more canvas text or fonts than it keeps (${recordedLossCount(
      loss.count
    )})`;
  }
  if (detail === "keystroke-probe-capture") {
    // The recorded count mixes request rows the probe could not read in full
    // with candidate fields it skipped (outside the viewport, an unsupported
    // type, past its field bound) or could not finish testing, and no warning
    // line separates the two. "The readback did not finish" was false whenever
    // the loss was a skipped field, so the sentence names both causes.
    return `${presentation[0]} did not fully test every field it found, or could not read every request in full (${recordedLossCount(
      loss.count
    )})`;
  }
  if (detail === "keystroke-probe") {
    // Both of this detail's losses, a bound and a value the field refused,
    // leave the test incomplete rather than unfinished mid-run.
    return `${presentation[0]} did not complete its test (${recordedLossCount(loss.count)})`;
  }
  if (detail === "request-capture" && options.historicalMergedRequestAndByteLoss) {
    return `request recording and response-byte loading did not finish; the historical wire carries a combined ${recordedLossCount(
      loss.count
    )} that cannot be partitioned between the two ceilings`;
  }
  if (detail === RESPONSE_BYTE_CAPTURE_LOSS_DETAIL && loss.count > 0) {
    const ceiling = options.responseByteLimit
      ? `${options.responseByteLimit} aggregate response-byte ceiling`
      : "configured aggregate response-byte ceiling";
    return `${countLabel(loss.count, presentation)} ${
      loss.count === 1 ? "was" : "were"
    } truncated or refused at or after the ${ceiling}`;
  }
  if (detail === "request-upload" && loss.count > 0) {
    const ceiling = options.uploadByteLimit
      ? `${options.uploadByteLimit} aggregate upload-byte ceiling`
      : "configured aggregate upload-byte ceiling";
    return `${countLabel(loss.count, presentation)} ${
      loss.count === 1 ? "was" : "were"
    } truncated or refused at or after the ${ceiling}`;
  }
  if (detail === "proxy-traffic" && loss.count > 0) {
    return `${countLabel(loss.count, presentation)} ${
      loss.count === 1 ? "was" : "were"
    } refused by the connection and target safety budget`;
  }
  if (detail === "pagegraph-frame-scope") {
    return `the root graph includes ${countLabel(loss.count, presentation)} with unverified embedded request coverage. The missing request count is unknown`;
  }
  if (detail === "pagegraph-unsupported") {
    return `${presentation[0]} (${recordedLossCount(loss.count)})`;
  }
  if (presentation[1] !== undefined && loss.count > 0) {
    return `${countLabel(loss.count, presentation)} ${describedAction(loss.kind, loss.count)}`;
  }
  return `${presentation[0] ?? "evidence collection"} did not finish (${recordedLossCount(loss.count)})`;
}

export const KNOWN_CAPTURE_LOSS_DETAILS = Object.freeze(
  Object.keys(CAPTURE_LOSS_DETAIL_CONTRACT) as KnownCaptureLossDetail[]
);
