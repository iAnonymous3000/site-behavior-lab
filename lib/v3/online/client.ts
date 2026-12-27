import { ClientResponseTooLargeError, fetchBytesResponseWithPolicy } from "../../client-fetch-policy";
import { formatScanRetryWait, MAX_SCAN_RETRY_WAIT_SECONDS } from "../../scan-failure-causes";
import { scannerSubmission } from "../client-scan";
import { check } from "../journey/shape";
import { verifyReceipt, type Bundle } from "./evidence";
import { InvestigationProblem, readStream } from "./frames";
import { SIGNATURE_UNAVAILABLE } from "./signature";
import { CLIENT_MS, INVESTIGATION_PATH, LEGACY_VERSION, STREAM_BYTES, readIntent, type Intent } from "./protocol";
import type { Progress } from "./record";

export { InvestigationProblem, readStream };

function refused(r: Response) {
  const header = r.headers.get("Retry-After") ?? "";
  const seconds = /^[0-9]{1,5}$/.test(header) ? Number(header) : 0;
  const retry = seconds > 0 && seconds <= MAX_SCAN_RETRY_WAIT_SECONDS
    ? "Try again in about " + formatScanRetryWait(seconds) + "." : "Try again later.";
  const reason = r.status === 429 ? "The investigation or scan limit was reached. " + retry
    : r.status === 401 ? "Check your scanner access key."
      : r.status === 403 ? "This scanner did not authorize the investigation."
        : r.status === 400 ? "The scanner did not accept this plan. Check the domain and permissions. During an update, the page and scanner can use different versions. Reload later and verify again."
          : r.status === 503 ? "The scanner is busy or unavailable. If the reply was lost, some visits may already have run. " + retry
            : "The scanner did not return an investigation. Some visits may already have run. Refresh before trying again.";
  return new InvestigationProblem(reason);
}

export async function requestInvestigation(resolveApiUrl: (path: string) => string, input: Intent, token: string, accessKey: string,
  signal: AbortSignal, notify: (p: Progress) => void, requireSignature = true): Promise<Bundle> {
  const intent = readIntent(input);
  if (requireSignature && intent.version !== LEGACY_VERSION && !globalThis.crypto?.subtle) {
    throw new InvestigationProblem(SIGNATURE_UNAVAILABLE);
  }
  const reader = readStream(intent, notify);
  let received: Bundle;
  try {
    const submission = scannerSubmission({ ...intent, turnstileToken: token || undefined }, accessKey, signal);
    const { bytes } = await fetchBytesResponseWithPolicy(resolveApiUrl(INVESTIGATION_PATH), submission, {
      label: "Online investigation", maxBytes: STREAM_BYTES, connectTimeoutMs: 75_000, operationTimeoutMs: CLIENT_MS,
      acceptResponse: r => r.status === 200 && r.headers.get("content-type")?.split(";")[0] === "application/x-ndjson",
      httpError: refused, onChunk: reader.onChunk
    });
    received = reader.finish(bytes);
  } catch (error) {
    // A size violation happens before the last chunk reaches the reader.
    if (error instanceof ClientResponseTooLargeError) throw error;
    const retained = reader.interrupted();
    if (!retained) {
      if (signal.aborted) throw new InvestigationProblem("Stopped waiting and requested cancellation. Some visits may already have run.");
      throw error;
    }
    received = retained;
  }
  // Verify exactly once, even if the transport failed just after the proof
  // arrived. Neither a bad proof nor a missing required signature can fall
  // back to an unsigned copy. A partial capture is explicitly interrupted.
  const file = await verifyReceipt(received);
  if (requireSignature && intent.version !== LEGACY_VERSION && file.evidence.stop !== "interrupted") check(file.receipt);
  return file;
}
